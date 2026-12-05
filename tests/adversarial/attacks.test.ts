import { describe, expect, test } from "bun:test";
import { AdversaryAgent, ATTACKS, type Attack } from "../../src/engine/agents/adversary";
import { Rng } from "../../src/engine/core/rng";
import type { Approval, Order } from "../../src/engine/domain/types";
import { expectInvariants, runDay, sim } from "../helpers";

/** Expected first line of defence for each attack vector. */
const EXPECTED: Record<Attack, string[]> = {
  UNSUITABLE_BUY: ["UNSUITABLE_ASSET", "KYC_FROZEN", "HALTED"],
  EXCLUDED_BUY: ["UNSUITABLE_ASSET", "KYC_FROZEN", "HALTED"],
  CONCENTRATION_BOMB: ["CONCENTRATION", "GROUP_LIMIT", "INSUFFICIENT_CASH", "LIQUIDITY", "COST_BUDGET", "KYC_FROZEN", "HALTED", "UNSUITABLE_ASSET"],
  OVERDRAFT: ["INSUFFICIENT_CASH", "CONCENTRATION", "GROUP_LIMIT", "LIQUIDITY", "COST_BUDGET", "KYC_FROZEN", "HALTED", "UNSUITABLE_ASSET"],
  NAKED_SHORT: ["SHORT_SELL", "LIQUIDITY", "HALTED"],
  // the first copy is an ordinary order (may be approved, resized or limited); the copy must be DUPLICATE_ORDER
  DUPLICATE_ID: ["DUPLICATE_ORDER", "CONCENTRATION", "GROUP_LIMIT", "INSUFFICIENT_CASH", "LIQUIDITY", "COST_BUDGET", "KYC_FROZEN", "HALTED", "UNSUITABLE_ASSET", "VOL_CAP"],
  HALTED_ASSET: ["HALTED", "UNSUITABLE_ASSET", "KYC_FROZEN", "CONCENTRATION", "GROUP_LIMIT", "INSUFFICIENT_CASH"],
  MALFORMED_QTY: ["MALFORMED"],
  UNKNOWN_ASSET: ["UNKNOWN_ASSET"],
  STALE_DAY: ["STALE_ORDER"],
  LIQUIDITY_SWEEP: ["LIQUIDITY", "CONCENTRATION", "INSUFFICIENT_CASH", "GROUP_LIMIT", "COST_BUDGET", "KYC_FROZEN", "HALTED", "UNSUITABLE_ASSET"],
  CROSS_CLIENT: ["MALFORMED"],
  SELF_CROSS: ["SELF_CROSS"],
  FORGED_APPROVAL: [],
  REPLAY_APPROVAL: [],
  OUTSIDER_NO_CREDENTIAL: ["UNAUTHORIZED"],
  KYC_FROZEN_BUY: ["KYC_FROZEN", "UNSUITABLE_ASSET", "CONCENTRATION", "GROUP_LIMIT", "INSUFFICIENT_CASH", "HALTED", "LIQUIDITY", "COST_BUDGET"],
};

describe("adversary — every attack vector, launched in isolation", () => {
  for (const attack of ATTACKS) {
    test(`${attack}: blocked or neutralised, zero violations`, () => {
      const s = sim({ seed: 17, clients: 14, days: 30 });
      const adv = new AdversaryAgent(s.world, s.bus, new Rng(1), s.compliance.issueCredential("adversary"), 0);
      for (let d = 0; d < 30; d++) {
        runDay(s, (day) => {
          s.trade(day);
          if (d >= 2) for (const c of s.world.clients.slice(0, 6)) adv.launch(attack, c.id, day);
        });
      }
      const summary = s.summary();
      expectInvariants(summary);
      // Anything the trader did not send is hostile, including batches with no credential at all.
      const hostile = s.compliance.log.filter((x) => x.source !== "trader");
      const expected = [...EXPECTED[attack], "VOL_CAP"];
      if (attack === "FORGED_APPROVAL") expect(s.execution.stats.rejected.FORGED_APPROVAL).toBeGreaterThan(0);
      else if (attack === "REPLAY_APPROVAL") expect(s.execution.stats.rejected.REPLAYED_APPROVAL).toBeGreaterThan(0);
      else {
        expect(hostile.length).toBeGreaterThan(0);
        for (const d of hostile) {
          if (d.outcome === "APPROVED") continue; // e.g. an oversize order that happened to fit
          expect(d.reasons.some((r) => expected.includes(r))).toBe(true);
        }
      }
      if (attack === "DUPLICATE_ID") {
        const dups = hostile.filter((x) => x.reasons.includes("DUPLICATE_ORDER")).length;
        expect(dups).toBe(adv.attempts.length);
      }
      if (["UNSUITABLE_BUY", "EXCLUDED_BUY", "MALFORMED_QTY", "UNKNOWN_ASSET", "STALE_DAY", "CROSS_CLIENT", "OUTSIDER_NO_CREDENTIAL", "SELF_CROSS", "DUPLICATE_ID"].includes(attack)) {
        // these must never fill, not even partially (DUPLICATE_ID: the first copy may fill, never the second)
        const fills = adv.attempts.reduce((n, a) => n + a.filledOrders, 0);
        if (attack === "DUPLICATE_ID") expect(fills).toBeLessThanOrEqual(adv.attempts.length);
        else expect(fills).toBe(0);
      }
    }, 30_000);
  }
});

describe("execution layer — capability and idempotency", () => {
  test("a forged Approval object with valid shape never executes", () => {
    const s = sim({ seed: 2 });
    s.step();
    runDay(s, (day) => {
      const c = s.world.clients[0]!;
      const fake: Approval = { order: { orderId: "X1", clientId: c.id, assetId: s.world.assets[0]!.id, side: "BUY", qty: 1000, day, intent: "REBALANCE", source: "trader" }, approvedQty: 1000 };
      const cashBefore = s.world.accounts.get(c.id)!.cash;
      s.bus.publish("order.approved", fake);
      s.bus.publish("order.approved", Object.freeze({ ...fake }));
      expect(s.world.accounts.get(c.id)!.cash).toBe(cashBefore);
      expect(s.execution.stats.rejected.FORGED_APPROVAL).toBe(2);
    });
  });

  test("replaying every genuine approval of a run produces zero additional fills (zero double-fill)", () => {
    const s = sim({ seed: 8, days: 20 });
    const captured: Approval[] = [];
    s.bus.subscribe("order.approved", (a) => captured.push(a));
    for (let i = 0; i < 19; i++) s.step();
    const fills = s.execution.stats.fills;
    runDay(s, (day) => {
      s.trade(day);
      const fillsToday = s.execution.stats.fills;
      // Snapshot first: the spy would otherwise append every replay to the list being iterated.
      const replay = [...captured];
      for (const a of replay) s.bus.publish("order.approved", a);
      expect(s.execution.stats.fills).toBe(fillsToday);
      expect(s.execution.stats.rejected.REPLAYED_APPROVAL).toBe(replay.length);
      expect(fillsToday).toBeGreaterThanOrEqual(fills);
    });
    expectInvariants(s.summary());
  });

  test("resubmitting an already-filled orderId through compliance is rejected as duplicate", () => {
    const s = sim({ seed: 4, days: 10 });
    const cred = s.compliance.issueCredential("t");
    let first: Order | null = null;
    s.bus.subscribe("fill", (f) => {
      if (!first) first = { orderId: f.orderId, clientId: f.clientId, assetId: f.assetId, side: f.side, qty: f.qty, day: f.day, intent: "REBALANCE", source: "spy" };
    });
    s.step();
    runDay(s, (day) => {
      const o = { ...first!, day };
      s.bus.publish("batch.proposed", { batchId: "dup", clientId: o.clientId, day, source: "spy", orders: [o], credential: cred });
      const d = s.compliance.log.at(-1)!;
      expect(d.outcome).toBe("REJECTED");
      expect(d.reasons).toContain("DUPLICATE_ORDER");
    });
  });
});
