import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import type { Order, OrderBatch } from "../../src/engine/domain/types";
import { runDay, sim } from "../helpers";

/**
 * The compliance gate under arbitrary (including hostile) order flow from an
 * *entitled* submitter: whatever is proposed, the end-of-day audit must find
 * zero active breaches, zero unsuitable trades and an exact ledger.
 */
describe("compliance gate — property-based adversarial order flow", () => {
  const qtyArb = fc.oneof(
    fc.integer({ min: 1, max: 5_000 }),
    fc.integer({ min: 1, max: 10_000_000_000 }),
    fc.constantFrom(0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60, Number.MAX_SAFE_INTEGER),
  );

  test("property: random order batches never produce an audit violation", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e9 }),
        fc.array(
          fc.record({
            clientPick: fc.nat(),
            assetPick: fc.nat(),
            side: fc.constantFrom("BUY", "SELL", "SHORT" as never),
            qty: qtyArb,
            dayOffset: fc.constantFrom(0, 0, 0, -1, 1),
            dupId: fc.boolean(),
            intent: fc.constantFrom("REBALANCE", "LIQUIDATE_UNSUITABLE", "CURE_BREACH", "ADVERSARIAL" as const),
          }),
          { minLength: 1, maxLength: 25 },
        ),
        fc.integer({ min: 1, max: 6 }),
        (seed, specs, days) => {
          const s = sim({ seed, clients: 12, days: 30 });
          const cred = s.compliance.issueCredential("property-test");
          for (let d = 0; d < days; d++) {
            runDay(s, (day) => {
              s.trade(day); // legitimate flow first
              const clients = s.world.clients;
              const assets = s.world.assets;
              const byClient = new Map<string, Order[]>();
              specs.forEach((sp, i) => {
                const c = clients[sp.clientPick % clients.length]!;
                const a = assets[sp.assetPick % assets.length]!;
                const o: Order = {
                  orderId: sp.dupId && i > 0 ? `P-${day}-0` : `P-${day}-${i}`,
                  clientId: c.id,
                  assetId: a.id,
                  side: sp.side,
                  qty: sp.qty,
                  day: day + sp.dayOffset,
                  intent: sp.intent,
                  source: "property",
                };
                const list = byClient.get(c.id) ?? [];
                list.push(o);
                byClient.set(c.id, list);
            });
            for (const [clientId, orders] of byClient) {
              const batch: OrderBatch = { batchId: `PB-${day}-${clientId}`, clientId, day, source: "property", orders, credential: cred };
              s.bus.publish("batch.proposed", batch);
            }
            });
          }
          const summary = s.summary();
          expect(summary.invariants.violationsByCode).toEqual({});
          expect(summary.invariants.passed).toBe(true);
        },
      ),
      { numRuns: 60 },
    );
  }, 120_000);

  test("approvals never exceed requested quantity; malformed quantities are never approved", () => {
    const s = sim({ seed: 3, adversarial: true, adversaryIntensity: 10, days: 40 });
    s.run();
    for (const d of s.compliance.log) {
      expect(d.approvedQty).toBeLessThanOrEqual(Math.max(0, d.requestedQty));
      if (d.outcome === "REJECTED") expect(d.approvedQty).toBe(0);
      if (d.reasons.includes("MALFORMED")) expect(d.approvedQty).toBe(0);
    }
    expect(s.summary().invariants.passed).toBe(true);
  });
});
