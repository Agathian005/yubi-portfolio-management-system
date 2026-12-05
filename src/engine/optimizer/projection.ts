/**
 * Exact Euclidean projection onto the allocation polytope
 *
 *   P = { x : l_i <= x_i <= u_i,  lo_g <= Σ_{i∈g} x_i <= hi_g,  Σ x_i = 1 }
 *
 * where groups g partition the variables. KKT conditions give
 *
 *   x_i = clamp(v_i − θ − ν_g(i), l_i, u_i)
 *
 * with a global budget multiplier θ and per-group multipliers ν_g that are
 * non-zero only when a group band binds. For fixed θ each group's sum is
 * clamp(Σ clamp(v_i − θ, l_i, u_i), lo'_g, hi'_g), monotone in θ, so θ is found
 * by bisection and each ν_g by an inner bisection. O(n · iters), no QP solver.
 */

/**
 * The allocation polytope: per-asset bounds, each asset's group index, and per-group bounds. Weights must also
 * sum to 1.
 */
export interface PolytopeSpec {
  lower: Float64Array;
  upper: Float64Array;
  group: Int32Array; // group index per variable
  groupLo: Float64Array;
  groupHi: Float64Array;
}

/** No allocation satisfies every bound at once (for example, group minimums that add up to more than 100%). */
export class InfeasibleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InfeasibleError";
  }
}

const ITERS = 200;
const TOL = 1e-15;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Effective group bounds intersected with what the box constraints allow. */
export function effectiveGroupBounds(spec: PolytopeSpec): { lo: Float64Array; hi: Float64Array } {
  const G = spec.groupLo.length;
  const sumL = new Float64Array(G);
  const sumU = new Float64Array(G);
  for (let i = 0; i < spec.lower.length; i++) {
    const g = spec.group[i]!;
    sumL[g] = sumL[g]! + spec.lower[i]!;
    sumU[g] = sumU[g]! + spec.upper[i]!;
  }
  const lo = new Float64Array(G);
  const hi = new Float64Array(G);
  for (let g = 0; g < G; g++) {
    lo[g] = Math.max(spec.groupLo[g]!, sumL[g]!);
    hi[g] = Math.min(spec.groupHi[g]!, sumU[g]!);
    if (lo[g]! > hi[g]! + 1e-12) {
      throw new InfeasibleError(`group ${g}: lower ${lo[g]} > upper ${hi[g]}`);
    }
  }
  return { lo, hi };
}

/** Throw InfeasibleError unless some allocation satisfies every bound in `spec`. */
export function checkFeasible(spec: PolytopeSpec): void {
  for (let i = 0; i < spec.lower.length; i++) {
    if (spec.lower[i]! > spec.upper[i]! + 1e-12) throw new InfeasibleError(`var ${i}: lower > upper`);
  }
  const { lo, hi } = effectiveGroupBounds(spec);
  let sLo = 0;
  let sHi = 0;
  for (let g = 0; g < lo.length; g++) {
    sLo += lo[g]!;
    sHi += hi[g]!;
  }
  if (sLo > 1 + 1e-12 || sHi < 1 - 1e-12) throw new InfeasibleError(`budget infeasible: Σlo=${sLo}, Σhi=${sHi}`);
}

/** The closest point of the polytope to `v` (one-off use; for repeated projections build a `projector(spec)` once). */
export function project(v: Float64Array, spec: PolytopeSpec, out = new Float64Array(v.length)): Float64Array {
  return projector(spec)(v, out);
}

/**
 * A projection onto one fixed polytope. Group membership and effective bounds
 * are computed once, so an optimizer calling it every iteration pays only for
 * the bisections.
 */
export function projector(spec: PolytopeSpec): (v: Float64Array, out?: Float64Array) => Float64Array {
  const n = spec.lower.length;
  const G = spec.groupLo.length;
  const { lo, hi } = effectiveGroupBounds(spec);
  const members: number[][] = Array.from({ length: G }, () => []);
  for (let i = 0; i < n; i++) members[spec.group[i]!]!.push(i);
  return (v, out = new Float64Array(n)) => projectOnto(v, spec, lo, hi, members, out);
}

function projectOnto(v: Float64Array, spec: PolytopeSpec, lo: Float64Array, hi: Float64Array, members: number[][], out: Float64Array): Float64Array {
  const n = v.length;
  const G = lo.length;
  const rawGroupSum = (g: number, shift: number): number => {
    let s = 0;
    for (const i of members[g]!) s += clamp(v[i]! - shift, spec.lower[i]!, spec.upper[i]!);
    return s;
  };
  const total = (theta: number): number => {
    let s = 0;
    for (let g = 0; g < G; g++) s += clamp(rawGroupSum(g, theta), lo[g]!, hi[g]!);
    return s;
  };

  let vmin = Infinity;
  let vmax = -Infinity;
  for (let i = 0; i < n; i++) {
    vmin = Math.min(vmin, v[i]! - spec.upper[i]!);
    vmax = Math.max(vmax, v[i]! - spec.lower[i]!);
  }
  let a = vmin - 1;
  let b = vmax + 1;
  for (let k = 0; k < ITERS && b - a > TOL * (1 + Math.abs(a)); k++) {
    const m = 0.5 * (a + b);
    if (total(m) > 1) a = m;
    else b = m;
  }
  const theta = 0.5 * (a + b);

  for (let g = 0; g < G; g++) {
    const idx = members[g]!;
    if (idx.length === 0) continue;
    const raw = rawGroupSum(g, theta);
    const target = clamp(raw, lo[g]!, hi[g]!);
    let shift = theta;
    if (raw !== target) {
      // Bracket: below min(v−u) every member sits at its upper bound, above max(v−l) at its lower.
      let ga = theta;
      let gb = theta;
      for (const i of idx) {
        ga = Math.min(ga, v[i]! - spec.upper[i]! - 1);
        gb = Math.max(gb, v[i]! - spec.lower[i]! + 1);
      }
      for (let k = 0; k < ITERS && gb - ga > TOL * (1 + Math.abs(ga)); k++) {
        const m = 0.5 * (ga + gb);
        if (rawGroupSum(g, m) > target) ga = m;
        else gb = m;
      }
      shift = 0.5 * (ga + gb);
    }
    for (const i of idx) out[i] = clamp(v[i]! - shift, spec.lower[i]!, spec.upper[i]!);
  }

  // Absorb floating residue into the variable with the most slack (keeps Σ = 1 to ~1e-15).
  let sum = 0;
  for (let i = 0; i < n; i++) sum += out[i]!;
  const resid = 1 - sum;
  if (resid !== 0) {
    let best = -1;
    let bestSlack = 0;
    for (let i = 0; i < n; i++) {
      const slack = resid > 0 ? spec.upper[i]! - out[i]! : out[i]! - spec.lower[i]!;
      if (slack > bestSlack) {
        bestSlack = slack;
        best = i;
      }
    }
    if (best >= 0) out[best] = out[best]! + (resid > 0 ? Math.min(resid, bestSlack) : -Math.min(-resid, bestSlack));
  }
  return out;
}
