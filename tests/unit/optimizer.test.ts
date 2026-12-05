/**
 * The polytope projection and the constrained mean-variance optimizer: feasibility, optimality
 * conditions and sign sanity.
 */

import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { mat, quadForm } from "../../src/engine/core/linalg";
import { Rng } from "../../src/engine/core/rng";
import { optimize } from "../../src/engine/optimizer/mvo";
import { checkFeasible, InfeasibleError, project, type PolytopeSpec } from "../../src/engine/optimizer/projection";

const EPS = 1e-9;

/** Random feasible polytope: n vars in G groups (+ a cash var in its own group). */
function randomSpec(r: Rng, n: number, G: number): PolytopeSpec {
  const lower = new Float64Array(n + 1);
  const upper = new Float64Array(n + 1);
  const group = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    group[i] = r.int(0, G - 1);
    upper[i] = r.bool(0.15) ? 0 : r.uniform(0.02, 0.6);
    if (r.bool(0.1)) lower[i] = upper[i] = upper[i]! * r.next(); // frozen (halted)
  }
  // Frozen (halted) weights are real current weights in production, so they sum to <= 1.
  let frozenTotal = 0;
  for (let i = 0; i < n; i++) frozenTotal += lower[i]!;
  if (frozenTotal > 0.9) {
    for (let i = 0; i < n; i++) {
      if (lower[i]! > 0) {
        lower[i] = (lower[i]! * 0.9) / frozenTotal;
        upper[i] = lower[i]!;
      }
    }
  }
  group[n] = G;
  lower[n] = r.uniform(0, 0.1);
  upper[n] = 1;
  const groupLo = new Float64Array(G + 1);
  const groupHi = new Float64Array(G + 1);
  for (let g = 0; g < G; g++) groupHi[g] = r.uniform(0.05, 1);
  // keep frozen vars feasible w.r.t. group caps (mirrors the PM's feasibility repair: sum per group)
  const frozen = new Float64Array(G + 1);
  for (let i = 0; i < n; i++) frozen[group[i]!] = frozen[group[i]!]! + lower[i]!;
  for (let g = 0; g < G; g++) groupHi[g] = Math.max(groupHi[g]!, frozen[g]!);
  let fixed = 0;
  for (let i = 0; i < n; i++) fixed += lower[i]!;
  lower[n] = Math.min(lower[n]!, Math.max(0, 1 - fixed));
  groupLo[G] = lower[n]!;
  groupHi[G] = 1;
  return { lower, upper, group, groupLo, groupHi };
}

function feasible(x: Float64Array, s: PolytopeSpec): void {
  let sum = 0;
  const gs = new Float64Array(s.groupLo.length);
  for (let i = 0; i < x.length; i++) {
    expect(x[i]!).toBeGreaterThanOrEqual(s.lower[i]! - EPS);
    expect(x[i]!).toBeLessThanOrEqual(s.upper[i]! + EPS);
    sum += x[i]!;
    gs[s.group[i]!] = gs[s.group[i]!]! + x[i]!;
  }
  expect(Math.abs(sum - 1)).toBeLessThan(1e-9);
  for (let g = 0; g < gs.length; g++) {
    expect(gs[g]!).toBeLessThanOrEqual(s.groupHi[g]! + EPS);
    expect(gs[g]!).toBeGreaterThanOrEqual(s.groupLo[g]! - EPS);
  }
}

describe("exact polytope projection", () => {
  test("property: output is feasible and satisfies the projection variational inequality", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e7 }), fc.integer({ min: 1, max: 14 }), fc.integer({ min: 1, max: 4 }), (seed, n, G) => {
        const r = new Rng(seed);
        const spec = randomSpec(r, n, G);
        const v = Float64Array.from({ length: n + 1 }, () => r.normal());
        const x = project(v, spec);
        feasible(x, spec);
        // For the true projection x of v onto convex P: (v − x)·(y − x) ≤ 0 for every y ∈ P.
        for (let k = 0; k < 10; k++) {
          const y = project(Float64Array.from({ length: n + 1 }, () => r.normal() * 3), spec);
          let ip = 0;
          for (let i = 0; i <= n; i++) ip += (v[i]! - x[i]!) * (y[i]! - x[i]!);
          expect(ip).toBeLessThanOrEqual(1e-8);
        }
      }),
      { numRuns: 400 },
    );
  });

  test("projection of a feasible point is the identity", () => {
    const r = new Rng(11);
    const spec = randomSpec(r, 6, 2);
    const x = project(Float64Array.from({ length: 7 }, () => r.normal()), spec);
    const xx = project(x, spec);
    for (let i = 0; i < 7; i++) expect(xx[i]!).toBeCloseTo(x[i]!, 9);
  });

  test("infeasible specs are rejected, not silently violated", () => {
    const spec: PolytopeSpec = {
      lower: Float64Array.from([0.7, 0.6]),
      upper: Float64Array.from([1, 1]),
      group: Int32Array.from([0, 1]),
      groupLo: Float64Array.from([0, 0]),
      groupHi: Float64Array.from([1, 1]),
    };
    expect(() => checkFeasible(spec)).toThrow(InfeasibleError);
  });
});

describe("constrained mean–variance optimiser", () => {
  function problem(seed: number, n: number) {
    const r = new Rng(seed);
    const cov = mat(n + 1);
    const B = Array.from({ length: n }, () => Array.from({ length: 3 }, () => r.normal() * 0.1));
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += B[i]![k]! * B[j]![k]!;
        cov.data[i * (n + 1) + j] = s + (i === j ? r.uniform(0.0004, 0.04) : 0);
      }
    const mu = Float64Array.from({ length: n + 1 }, (_, i) => (i === n ? 0.03 : r.uniform(0, 0.12)));
    const spec = randomSpec(r, n, 3);
    const current = project(Float64Array.from({ length: n + 1 }, () => r.next()), spec);
    return { cov, mu, spec, current, r };
  }

  test("property: result is feasible and meets the vol cap whenever the min-variance point does", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1e7 }), fc.integer({ min: 2, max: 14 }), fc.double({ min: 0.01, max: 0.3, noNaN: true }), (seed, n, cap) => {
        const { cov, mu, spec, current } = problem(seed, n);
        const res = optimize({ mu, cov, current, spec, riskAversion: 3, turnoverAversion: 0.5, volCap: cap });
        feasible(res.weights, spec);
        expect(Number.isFinite(res.vol)).toBe(true);
        expect(res.vol).toBeCloseTo(Math.sqrt(quadForm(cov, res.weights)), 12);
        // The min-variance attainable vol (cash is free; frozen vars force exposure).
        const minVar = optimize({ mu: new Float64Array(n + 1), cov, current, spec, riskAversion: 1e6, turnoverAversion: 0, volCap: 0 });
        if (minVar.vol < cap * 0.999) expect(res.volCapMet).toBe(true);
      }),
      { numRuns: 150 },
    );
  });

  test("never allocates to zero-capacity (ineligible) assets", () => {
    const { cov, mu, spec, current } = problem(5, 8);
    spec.upper[3] = 0;
    spec.lower[3] = 0;
    mu[3] = 10; // irresistible expected return
    const res = optimize({ mu, cov, current, spec, riskAversion: 1, turnoverAversion: 0, volCap: 1 });
    expect(res.weights[3]!).toBeLessThanOrEqual(1e-12);
  });

  test("higher expected return tilts weight toward that asset (sanity of sign conventions)", () => {
    const { cov, spec, current } = problem(21, 6);
    for (let i = 0; i < 6; i++) {
      spec.upper[i] = 1;
      spec.lower[i] = 0;
    }
    spec.groupHi.fill(1);
    const base = Float64Array.from([0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.03]);
    const tilted = Float64Array.from(base);
    tilted[2] = 0.2;
    const a = optimize({ mu: base, cov, current, spec, riskAversion: 5, turnoverAversion: 0, volCap: 1 });
    const b = optimize({ mu: tilted, cov, current, spec, riskAversion: 5, turnoverAversion: 0, volCap: 1 });
    expect(b.weights[2]!).toBeGreaterThan(a.weights[2]!);
  });
});
