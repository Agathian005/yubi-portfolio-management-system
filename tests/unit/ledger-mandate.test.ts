/**
 * The ledger's atomicity and journal replay, and suitability rules checked against the auditor's
 * independent rule table.
 */

import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { independentSuitability } from "../../src/engine/agents/auditor";
import { Rng } from "../../src/engine/core/rng";
import { buildMandate, unsuitabilityReason, type ProfileState } from "../../src/engine/domain/mandate";
import type { Fill } from "../../src/engine/domain/types";
import { generateUniverse } from "../../src/engine/domain/universe";
import { Account, LedgerError, replayJournal } from "../../src/engine/ledger/account";

const fill = (over: Partial<Fill>): Fill => ({
  fillId: "F1",
  orderId: "O1",
  clientId: "C1",
  assetId: "A",
  side: "BUY",
  qty: 1000,
  execPriceCents: 10_000,
  grossCents: 10_000,
  commissionCents: 1,
  day: 0,
  intent: "REBALANCE",
  ...over,
});

describe("ledger account", () => {
  test("rejects overdraft, short sale and duplicate fills atomically", () => {
    const a = new Account("C1");
    a.credit(0, 10_001, "DEPOSIT");
    a.applyFill(fill({}));
    expect(a.cash).toBe(0);
    expect(a.qty("A")).toBe(1000);
    const before = JSON.stringify([a.cash, [...a.positions()], a.journal().length]);
    expect(() => a.applyFill(fill({ fillId: "F2", orderId: "O2" }))).toThrow(LedgerError); // overdraft
    expect(() => a.applyFill(fill({ fillId: "F3", orderId: "O3", side: "SELL", qty: 1001 }))).toThrow(LedgerError); // short
    expect(() => a.applyFill(fill({ fillId: "F1", orderId: "O9" }))).toThrow(LedgerError); // duplicate fill id
    expect(() => a.applyFill(fill({ fillId: "F9", orderId: "O1" }))).toThrow(LedgerError); // duplicate order id
    expect(() => a.debit(1, 1, "w")).toThrow(LedgerError);
    expect(JSON.stringify([a.cash, [...a.positions()], a.journal().length])).toBe(before);
  });

  test("property: journal replay reproduces cash and positions exactly after random valid activity", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e7 }), (seed) => {
        const r = new Rng(seed);
        const a = new Account("C1");
        a.credit(0, r.int(1, 1e9), "DEPOSIT");
        for (let k = 0; k < 60; k++) {
          const asset = r.pick(["A", "B", "C"]);
          const roll = r.next();
          try {
            if (roll < 0.15) a.credit(k, r.int(0, 1e6), "CONTRIBUTION");
            else if (roll < 0.25) a.debit(k, r.int(0, 1e6), "w");
            else {
              const side = r.bool() ? "BUY" : "SELL";
              const qty = side === "SELL" ? Math.max(1, Math.floor(a.qty(asset) * r.next())) : r.int(1, 1e6);
              a.applyFill(fill({ fillId: `F${k}`, orderId: `O${k}`, side, qty, assetId: asset, grossCents: r.int(0, 1e7), commissionCents: r.int(0, 100), day: k }));
            }
          } catch (e) {
            expect(e).toBeInstanceOf(LedgerError);
          }
          expect(a.cash).toBeGreaterThanOrEqual(0);
          for (const q of a.positions().values()) expect(q).toBeGreaterThan(0);
        }
        const rep = replayJournal(a.journal());
        expect(rep.cash).toBe(a.cash);
        expect([...rep.positions].sort()).toEqual([...a.positions()].sort());
      }),
      { numRuns: 300 },
    );
  });
});

const profileArb = fc.record({
  clientId: fc.constant("C1"),
  age: fc.integer({ min: 18, max: 100 }),
  accountType: fc.constantFrom("TAXABLE", "RETIREMENT", "TRUST" as const),
  riskScore: fc.integer({ min: 1, max: 5 }),
  horizonYears: fc.oneof(fc.double({ min: 0.1, max: 3, noNaN: true }), fc.integer({ min: 1, max: 40 })),
  sophisticated: fc.boolean(),
  exclusions: fc.record({
    tags: fc.subarray(["fossil", "crypto", "complex", "sector", "esg", "illiquid", "leveraged", "property"]),
    assetIds: fc.subarray(["EQ-US", "UST-S", "BTC", "GOLD", "EQ-3X", "PCRED"]),
  }),
  kycValid: fc.boolean(),
  drawdownTolerance: fc.double({ min: 0.05, max: 0.5, noNaN: true }),
}) as fc.Arbitrary<ProfileState>;

describe("suitability", () => {
  const universe = generateUniverse(new Rng(1).fork("universe"), { includeAllOptional: true });

  test("property: N-version agreement — mandate eligibility ≡ auditor's independent rule table", () => {
    fc.assert(
      fc.property(profileArb, (p) => {
        const m = buildMandate(p, universe.assets, { day: 0, version: 1, liquidityNeed: 0, deRisk: false });
        for (const a of universe.assets) {
          expect(m.eligible[a.id]).toBe(independentSuitability(a, p) === null);
          if (!m.eligible[a.id]) expect(m.maxAssetWeightBps[a.id]).toBe(0);
        }
        expect(m.buyFrozen).toBe(!p.kycValid);
      }),
      { numRuns: 3000 },
    );
  });

  test("property: mandate limits are internally consistent and feasible", () => {
    fc.assert(
      fc.property(profileArb, fc.double({ min: 0, max: 2, noNaN: true }), fc.boolean(), (p, need, deRisk) => {
        const m = buildMandate(p, universe.assets, { day: 0, version: 1, liquidityNeed: Math.min(1, need), deRisk });
        expect(m.minCashBps).toBeGreaterThanOrEqual(100);
        expect(m.minCashBps).toBeLessThanOrEqual(10_000);
        expect(m.volCap).toBeGreaterThan(0);
        for (const b of Object.values(m.groupBands)) expect(b.minBps).toBeLessThanOrEqual(b.maxBps);
        if (p.riskScore < 5 || !p.sophisticated) expect(m.groupBands.ALTERNATIVES.maxBps).toBe(0);
      }),
      { numRuns: 1000 },
    );
  });

  test("concrete rules", () => {
    const asset = (id: string) => universe.assets.find((a) => a.id === id)!;
    const base: ProfileState = {
      clientId: "C",
      age: 40,
      accountType: "TAXABLE",
      riskScore: 5,
      horizonYears: 10,
      sophisticated: true,
      exclusions: { tags: [], assetIds: [] },
      kycValid: true,
      drawdownTolerance: 0.3,
    };
    expect(unsuitabilityReason(asset("BTC"), base)).toBeNull();
    expect(unsuitabilityReason(asset("BTC"), { ...base, sophisticated: false })).toContain("complex");
    expect(unsuitabilityReason(asset("EQ-3X"), { ...base, accountType: "RETIREMENT" })).toContain("retirement");
    expect(unsuitabilityReason(asset("EQ-US"), { ...base, riskScore: 2 })).toContain("risk rating");
    expect(unsuitabilityReason(asset("EQ-US"), { ...base, horizonYears: 1.5 })).toContain("risk rating");
    expect(unsuitabilityReason(asset("UST-L"), { ...base, horizonYears: 0.5 })).toContain("risk rating");
    expect(unsuitabilityReason(asset("PCRED"), { ...base, horizonYears: 3 })).toContain("illiquid");
    expect(unsuitabilityReason(asset("EQ-NRG"), { ...base, exclusions: { tags: ["fossil"], assetIds: [] } })).toContain("fossil");
  });
});
