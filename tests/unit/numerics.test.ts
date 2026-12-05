/** The numeric building blocks: seeded random streams, linear algebra, and the covariance estimator. */

import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { cholesky, get, mat, quadForm, set } from "../../src/engine/core/linalg";
import { Rng } from "../../src/engine/core/rng";
import { mean, percentile, stdev } from "../../src/engine/core/stats";
import { ledoitWolf } from "../../src/engine/optimizer/covariance";

describe("rng", () => {
  test("deterministic per seed, independent per fork label", () => {
    const a = new Rng(7);
    const b = new Rng(7);
    const xs = Array.from({ length: 100 }, () => a.next());
    expect(Array.from({ length: 100 }, () => b.next())).toEqual(xs);
    const f1 = new Rng(7).fork("market");
    const f2 = new Rng(7).fork("clients");
    expect(f1.next()).not.toBe(f2.next());
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  test("normal and unit-variance Student-t moments are sane", () => {
    const r = new Rng(1);
    const z = Array.from({ length: 40_000 }, () => r.normal());
    expect(Math.abs(mean(z))).toBeLessThan(0.03);
    expect(Math.abs(stdev(z) - 1)).toBeLessThan(0.03);
    const t = Array.from({ length: 40_000 }, () => r.studentT(5));
    expect(Math.abs(stdev(t) - 1)).toBeLessThan(0.08);
    // fat tails: more 4-sigma events than a normal would give (~0.006%)
    expect(t.filter((x) => Math.abs(x) > 4).length).toBeGreaterThan(z.filter((x) => Math.abs(x) > 4).length);
  });

  test("int() covers inclusive bounds", () => {
    const r = new Rng(3);
    const seen = new Set(Array.from({ length: 1000 }, () => r.int(1, 3)));
    expect([...seen].sort()).toEqual([1, 2, 3]);
  });
});

describe("linalg", () => {
  test("cholesky reconstructs a PD matrix", () => {
    const m = mat(3);
    const vals = [
      [4, 2, 0.6],
      [2, 5, 1.5],
      [0.6, 1.5, 3],
    ];
    vals.forEach((row, i) => row.forEach((v, j) => set(m, i, j, v)));
    const L = cholesky(m);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += get(L, i, k) * get(L, j, k);
        expect(s).toBeCloseTo(vals[i]![j]!, 10);
      }
  });

  test("cholesky rejects an indefinite matrix", () => {
    const m = mat(2);
    set(m, 0, 0, 1);
    set(m, 1, 1, 1);
    set(m, 0, 1, 2);
    set(m, 1, 0, 2);
    expect(() => cholesky(m)).toThrow();
  });
});

describe("Ledoit–Wolf covariance", () => {
  test("property: estimate is symmetric PSD with shrinkage in [0,1]", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e6 }), fc.integer({ min: 2, max: 8 }), fc.integer({ min: 3, max: 60 }), (seed, p, T) => {
        const r = new Rng(seed);
        const window = Array.from({ length: T }, () => Float64Array.from({ length: p }, () => r.normal() * 0.01));
        const est = ledoitWolf(window);
        expect(est.shrinkage).toBeGreaterThanOrEqual(0);
        expect(est.shrinkage).toBeLessThanOrEqual(1);
        for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) expect(get(est.cov, i, j)).toBeCloseTo(get(est.cov, j, i), 14);
        for (let k = 0; k < 5; k++) {
          const w = Float64Array.from({ length: p }, () => r.normal());
          expect(quadForm(est.cov, w)).toBeGreaterThanOrEqual(-1e-12);
        }
      }),
      { numRuns: 200 },
    );
  });

  test("shrinks harder when the sample is short", () => {
    const r = new Rng(9);
    const draw = (T: number) => Array.from({ length: T }, () => Float64Array.from({ length: 10 }, () => r.normal() * 0.01));
    expect(ledoitWolf(draw(12)).shrinkage).toBeGreaterThan(ledoitWolf(draw(2000)).shrinkage);
  });

  test("degenerate windows do not crash", () => {
    expect(ledoitWolf([]).shrinkage).toBe(1);
    expect(ledoitWolf([new Float64Array(3)]).shrinkage).toBe(1);
    const flat = Array.from({ length: 20 }, () => new Float64Array(4));
    expect(Number.isFinite(get(ledoitWolf(flat).cov, 0, 0))).toBe(true);
  });
});

describe("stats", () => {
  test("percentile nearest-rank", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 100)).toBe(5);
    expect(percentile([], 50)).toBe(0);
  });
});
