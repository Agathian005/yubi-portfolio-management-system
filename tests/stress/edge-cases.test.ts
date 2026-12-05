/**
 * Extreme markets and awkward clients: crashes, halts, penny prices, impossible exclusions, oversized
 * withdrawals and sudden risk downgrades.
 */

import { describe, expect, test } from "bun:test";
import { Rng } from "../../src/engine/core/rng";
import { generateClients, validateClients } from "../../src/engine/domain/clients";
import type { Client } from "../../src/engine/domain/types";
import { generateUniverse, validateUniverse, ValidationError } from "../../src/engine/domain/universe";
import { ORDER_PARTICIPATION_CAP } from "../../src/engine/market/costs";
import { Simulation } from "../../src/engine/sim/simulation";
import { expectInvariants, sim } from "../helpers";

const universe = () => generateUniverse(new Rng(77).fork("universe"), { includeAllOptional: true });
const baseClient = (over: Partial<Client> = {}): Client => ({
  id: "X1",
  label: "edge",
  age: 50,
  accountType: "TAXABLE",
  riskScore: 3,
  horizonYears: 10,
  sophisticated: false,
  initialCashCents: 100_000_00,
  drawdownTolerance: 0.2,
  exclusions: { tags: [], assetIds: [] },
  cashflows: [],
  events: [],
  ...over,
});

describe("market stress", () => {
  test("maximum stress (5×): crashes, crises, halts — invariants hold", () => {
    const { summary } = sim({ seed: 1234, stress: 5, clients: 20, days: 126 }).run();
    expectInvariants(summary);
    expect(summary.market.regimeDays.CRISIS).toBeGreaterThan(0);
  }, 60_000);

  test("flash crash of −40% on day 5 and every asset halted for days 10–14", () => {
    const u = universe();
    const shocks = [
      { day: 5, kind: "CRASH" as const, magnitude: -0.4, label: "flash crash" },
      ...u.assets.map((a) => ({ day: 10, kind: "HALT" as const, assetId: a.id, duration: 5, label: "market closed" })),
    ];
    const s = new Simulation({ universe: u, clients: 15, days: 40, warmupDays: 126, seed: 3, shocks });
    const fillsOnHaltDays: number[] = [];
    for (let d = 0; d < 40; d++) {
      const before = s.execution.stats.fills;
      s.step();
      if (d >= 10 && d < 15) fillsOnHaltDays.push(s.execution.stats.fills - before);
    }
    expect(fillsOnHaltDays.every((n) => n === 0)).toBe(true);
    expectInvariants(s.summary());
  });

  test("prices pinned at the 1-cent floor never produce zero/negative prices or overflow", () => {
    const u = universe();
    for (const a of u.assets) a.initialPrice = 0.02;
    const { summary } = new Simulation({ universe: u, clients: 12, days: 42, warmupDays: 63, seed: 9, stress: 3 }).run();
    expectInvariants(summary);
  });
});

describe("client edge cases", () => {
  test("client whose exclusions rule out every product stays in cash and never trades", () => {
    const u = universe();
    const locked = baseClient({ id: "LOCK", exclusions: { tags: [], assetIds: u.assets.map((a) => a.id) } });
    const s = new Simulation({ universe: u, clientBook: [locked, baseClient({ id: "OK" })], days: 30, warmupDays: 63 });
    s.run();
    expect(s.world.accounts.get("LOCK")!.positions().size).toBe(0);
    expect(s.execution.stats.fills).toBeGreaterThan(0); // the other client still trades
    expectInvariants(s.summary());
  });

  test("withdrawal larger than the whole account: pays what exists, defers the rest, never overdraws", () => {
    const c = baseClient({ id: "DRAIN", cashflows: [{ day: 10, amountCents: 500_000_00, kind: "WITHDRAWAL" }] });
    const s = new Simulation({ universe: universe(), clientBook: [c], days: 30, warmupDays: 63 });
    s.run();
    const w = s.clientService.withdrawals.get("DRAIN")!;
    expect(w.paidCents).toBeGreaterThan(0);
    expect(w.paidCents).toBeLessThan(500_000_00);
    expect(w.deferredEvents).toBeGreaterThan(0);
    expect(s.world.accounts.get("DRAIN")!.cash).toBeGreaterThanOrEqual(0);
    expectInvariants(s.summary());
  });

  test("risk downgrade 5→1 mid-run forces liquidation of now-unsuitable holdings via sells only", () => {
    const c = baseClient({ id: "DOWN", riskScore: 5, sophisticated: true, events: [{ day: 15, type: "RISK_CHANGE", riskScore: 1, reason: "test" }] });
    const s = new Simulation({ universe: universe(), clientBook: [c], days: 40, warmupDays: 63 });
    s.run();
    const m = s.world.mandates.get("DOWN")!;
    for (const [id] of s.world.accounts.get("DOWN")!.positions()) expect(m.eligible[id] || s.world.isHalted(id)).toBe(true);
    const buysAfter = s.compliance.log.filter((d) => d.clientId === "DOWN" && d.day >= 15 && d.side === "BUY" && d.outcome !== "REJECTED");
    for (const b of buysAfter) expect(m.eligible[b.assetId]).toBe(true);
    expectInvariants(s.summary());
  });

  test("KYC lapse freezes buys (sells still allowed) until renewal", () => {
    const c = baseClient({ id: "KYC", cashflows: [{ day: 12, amountCents: 50_000_00, kind: "CONTRIBUTION" }], events: [{ day: 10, type: "KYC_EXPIRED" }, { day: 25, type: "KYC_RENEWED" }] });
    const s = new Simulation({ universe: universe(), clientBook: [c], days: 40, warmupDays: 63 });
    s.run();
    const fills = s.world.accounts.get("KYC")!.journal().filter((e) => e.kind === "BUY");
    expect(fills.filter((e) => e.day >= 10 && e.day < 25).length).toBe(0);
    expect(fills.some((e) => e.day >= 25)).toBe(true); // contribution invested after renewal
    expectInvariants(s.summary());
  });

  test("whale account: liquidity caps throttle orders instead of breaching ADV limits", () => {
    const u = universe();
    for (const a of u.assets) a.advDollars = Math.min(a.advDollars, 5e6);
    const whale = baseClient({ id: "WHALE", initialCashCents: 2_000_000_000_00 });
    const s = new Simulation({ universe: u, clientBook: [whale], days: 30, warmupDays: 63 });
    let atCap = 0;
    s.bus.subscribe("fill", (f) => {
      if (f.qty === Math.floor(s.world.adv(f.assetId) * ORDER_PARTICIPATION_CAP)) atCap++;
    });
    const { summary } = s.run();
    expectInvariants(summary);
    expect(atCap).toBeGreaterThan(0); // orders were cut to the cap rather than breaching it
  });

  test("micro account ($10) does not crash on min-trade sizing", () => {
    const { summary } = new Simulation({ universe: universe(), clientBook: [baseClient({ id: "MICRO", initialCashCents: 1000 })], days: 21, warmupDays: 63 }).run();
    expectInvariants(summary);
  });

  test("single-day simulation", () => {
    const { summary } = sim({ days: 1 }).run();
    expectInvariants(summary);
  });
});

describe("input validation (out-of-sample data files)", () => {
  test("rejects malformed client books with a precise message", () => {
    const good = generateClients(new Rng(1), 3, 50, universe().assets);
    expect(() => validateClients([])).toThrow(ValidationError);
    expect(() => validateClients([{ ...good[0]!, riskScore: 9 }])).toThrow(/riskScore/);
    expect(() => validateClients([good[0]!, good[0]!])).toThrow(/duplicate/);
    expect(() => validateClients([{ ...good[0]!, initialCashCents: 10.5 }])).toThrow(/initialCashCents/);
    expect(() => validateClients([{ ...good[0]!, cashflows: [{ day: 1, amountCents: -5, kind: "WITHDRAWAL" }] }])).toThrow(/cashflow/);
    expect(validateClients(good)).toHaveLength(3);
  });

  test("rejects malformed universes", () => {
    const u = universe();
    expect(() => validateUniverse({ ...u, assets: [] })).toThrow(ValidationError);
    expect(() => validateUniverse({ ...u, assets: [...u.assets, u.assets[0]!] })).toThrow(/duplicate/);
    expect(() => validateUniverse({ ...u, assets: [{ ...u.assets[0]!, riskRating: 0 }] })).toThrow(/riskRating/);
    expect(() => validateUniverse({ ...u, cashYield: Number.NaN })).toThrow(/cashYield/);
  });
});

describe("scale", () => {
  test("10× book (500 clients × 1 year) completes with invariants intact", () => {
    const t0 = performance.now();
    const { summary } = new Simulation({ seed: 11, clients: 500, days: 252 }).run();
    expectInvariants(summary);
    expect(performance.now() - t0).toBeLessThan(90_000);
  }, 120_000);
});
