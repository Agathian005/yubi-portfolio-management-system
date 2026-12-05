import { matVec, maxEigen, portfolioVol, type Mat } from "../core/linalg";
import { checkFeasible, projector, type PolytopeSpec } from "./projection";

/** Weight precision: 1e-7 of a $100M account is $10, below the minimum trade size. */
const TOL = 1e-7;
const MAX_ITERS = 500;
const MAX_LAMBDA_DOUBLINGS = 24;

/** One portfolio problem: expected returns, risk model, current weights and the mandate's constraints as a polytope. */
export interface OptimizeInput {
  /** Expected annual returns (last element is cash). */
  mu: Float64Array;
  /** Annualised covariance including a zero cash row/column. */
  cov: Mat;
  /** Largest eigenvalue of cov, if already known (it only changes when cov does). */
  covMaxEigen?: number;
  /** Current weights; also the turnover anchor. */
  current: Float64Array;
  spec: PolytopeSpec;
  riskAversion: number;
  turnoverAversion: number;
  /** Ex-ante annual vol ceiling (already including safety margin). */
  volCap: number;
}

/** Target weights (last entry is cash), their ex-ante volatility, and whether that volatility is within the cap. */
export interface OptimizeResult {
  weights: Float64Array;
  vol: number;
  volCapMet: boolean;
}

/**
 * Solve  max μᵀx − (λ/2)xᵀΣx − (γ/2)‖x − x₀‖²  s.t. x ∈ P
 * with FISTA (accelerated projected gradient, with adaptive restart) using the
 * exact projection onto P. The vol ceiling is enforced by doubling λ until
 * √(xᵀΣx) ≤ cap; cash (zero variance) is always in P, so a large enough λ
 * reaches the minimum-variance point and the cap is met whenever it is attainable.
 */
export function optimize(input: OptimizeInput): OptimizeResult {
  checkFeasible(input.spec);
  const n = input.mu.length;
  const project = projector(input.spec);
  const sigmaMax = input.covMaxEigen ?? maxEigen(input.cov);
  let lambda = input.riskAversion;
  let start = project(input.current);
  let best: OptimizeResult | null = null;

  const grad = new Float64Array(n);
  const sv = new Float64Array(n);
  const cand = new Float64Array(n);
  for (let round = 0; round < MAX_LAMBDA_DOUBLINGS; round++) {
    const step = 1 / (lambda * sigmaMax + input.turnoverAversion + 1e-12);
    let x = Float64Array.from(start);
    let next = new Float64Array(n);
    const y = Float64Array.from(start);
    let t = 1;
    for (let iter = 0; iter < MAX_ITERS; iter++) {
      matVec(input.cov, y, sv);
      for (let i = 0; i < n; i++) {
        grad[i] = -input.mu[i]! + lambda * sv[i]! + input.turnoverAversion * (y[i]! - input.current[i]!);
        cand[i] = y[i]! - step * grad[i]!;
      }
      project(cand, next);
      // Adaptive restart (O'Donoghue & Candès): drop the momentum when it points uphill.
      let uphill = 0;
      for (let i = 0; i < n; i++) uphill += (y[i]! - next[i]!) * (next[i]! - x[i]!);
      const tNext = uphill > 0 ? 1 : (1 + Math.sqrt(1 + 4 * t * t)) / 2;
      const momentum = uphill > 0 ? 0 : (t - 1) / tNext;
      let delta = 0;
      for (let i = 0; i < n; i++) {
        const d = next[i]! - x[i]!;
        delta = Math.max(delta, Math.abs(d));
        y[i] = next[i]! + momentum * d;
      }
      [x, next] = [next, x];
      t = tNext;
      if (delta < TOL) break;
    }
    const vol = portfolioVol(input.cov, x);
    if (!Number.isFinite(vol)) throw new Error("optimizer produced non-finite volatility");
    const result: OptimizeResult = { weights: x, vol, volCapMet: vol <= input.volCap };
    if (result.volCapMet) return result;
    if (!best || vol < best.vol) best = result;
    lambda *= 2;
    start = x;
  }
  return best!;
}
