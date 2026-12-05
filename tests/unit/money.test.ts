/**
 * Exact money arithmetic: rounding direction, overflow detection, and the budget and limit boundaries
 * compliance relies on.
 */

import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  adjustPrice,
  capFromBps,
  feeBps,
  maxQtyForBudget,
  MoneyError,
  notional,
  ratioWithinBps,
  weightToBps,
} from "../../src/engine/core/money";
import { impactBps, quote } from "../../src/engine/market/costs";

describe("money: exact integer arithmetic", () => {
  test("notional rounds in the documented direction", () => {
    expect(notional(1, 1, "floor")).toBe(0);
    expect(notional(1, 1, "ceil")).toBe(1);
    expect(notional(1500, 10_000, "floor")).toBe(15_000);
    expect(notional(-1, 1, "floor")).toBe(-1);
  });

  test("notional is exact beyond 2^53 intermediate products", () => {
    // qty * price = 9e15 * 9e3 overflows doubles; BigInt keeps it exact.
    const q = 9_000_000_000_000; // 9bn shares in milli units
    const p = 9_000; // $90
    expect(notional(q, p, "floor")).toBe(81_000_000_000_000);
  });

  test("overflow is detected, never silently wrapped", () => {
    expect(() => notional(Number.MAX_SAFE_INTEGER, 1_000_000, "floor")).toThrow(MoneyError);
    expect(() => notional(1.5, 100, "floor")).toThrow(MoneyError);
    expect(() => notional(Number.NaN, 100, "floor")).toThrow(MoneyError);
  });

  test("fees always round up; zero amount → zero fee", () => {
    expect(feeBps(1, 1)).toBe(1);
    expect(feeBps(0, 50)).toBe(0);
    expect(feeBps(10_000, 1)).toBe(1);
    expect(feeBps(10_001, 1)).toBe(2);
  });

  test("price adjustment rounds against the client on both sides", () => {
    expect(adjustPrice(10_001, 1, "BUY")).toBe(10_003); // ceil(10002.0001)
    expect(adjustPrice(10_001, 1, "SELL")).toBe(9_999); // floor(9999.9999)
  });

  test("property: ceil-notional of maxQtyForBudget never exceeds the budget, +1 milli does", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e12 }), fc.integer({ min: 1, max: 10_000_000 }), (budget, price) => {
        const q = maxQtyForBudget(budget, price);
        expect(notional(q, price, "ceil")).toBeLessThanOrEqual(budget);
        expect(notional(q + 1, price, "ceil")).toBeGreaterThan(budget);
      }),
      { numRuns: 2000 },
    );
  });

  test("property: ratioWithinBps agrees with exact rational comparison and capFromBps is its boundary", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e13 }), fc.integer({ min: 1, max: 1e13 }), fc.integer({ min: 0, max: 10_000 }), (num, den, bps) => {
        const exact = BigInt(num) * 10_000n <= BigInt(bps) * BigInt(den);
        expect(ratioWithinBps(num, den, bps)).toBe(exact);
        const cap = capFromBps(den, bps);
        expect(ratioWithinBps(cap, den, bps)).toBe(true);
        expect(ratioWithinBps(cap + 1, den, bps)).toBe(false);
      }),
      { numRuns: 3000 },
    );
  });

  test("weightToBps never loosens a limit", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1, noNaN: true }), (w) => {
        expect(weightToBps(w) / 10_000).toBeLessThanOrEqual(w + 1e-9);
      }),
    );
    expect(() => weightToBps(Number.NaN)).toThrow();
    expect(() => weightToBps(-0.1)).toThrow();
  });
});

describe("costs: execution model", () => {
  test("property: buy cash outlay and impact are monotone non-decreasing in quantity", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1e9 }),
        fc.integer({ min: 1, max: 1e9 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 1000, max: 1e12 }),
        (a, b, price, spread, adv) => {
          const [q1, q2] = a <= b ? [a, b] : [b, a];
          expect(impactBps(q1, adv)).toBeLessThanOrEqual(impactBps(q2, adv));
          const c1 = -quote("BUY", q1, price, spread, adv).cashDeltaCents;
          const c2 = -quote("BUY", q2, price, spread, adv).cashDeltaCents;
          expect(c1).toBeLessThanOrEqual(c2);
        },
      ),
      { numRuns: 2000 },
    );
  });

  test("sell proceeds never exceed mark value; buy cost never below it", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e9 }), fc.integer({ min: 1, max: 1_000_000 }), fc.integer({ min: 0, max: 50 }), (q, price, spread) => {
        const mark = notional(q, price, "floor");
        expect(quote("SELL", q, price, spread, 1e12).cashDeltaCents).toBeLessThanOrEqual(mark);
        expect(-quote("BUY", q, price, spread, 1e12).cashDeltaCents).toBeGreaterThanOrEqual(mark);
      }),
      { numRuns: 2000 },
    );
  });
});
