import { TRADING_DAYS_PER_YEAR } from "../core/stats";
import { mat, type Mat } from "../core/linalg";

/**
 * A shrunk covariance estimate. `cov` is annualised, `shrinkage` is the Ledoit–Wolf weight on the target,
 * `means` are annualised mean log returns.
 */
export interface CovEstimate {
  cov: Mat; // annualised
  shrinkage: number; // Ledoit–Wolf delta in [0,1]
  means: Float64Array; // annualised mean log return
}

/**
 * Ledoit–Wolf (2004) shrinkage of the sample covariance toward a scaled
 * identity: Σ = δ·μI + (1−δ)·S, with the analytically optimal δ.
 * Robust when the window (≈126 days) is not ≫ the number of assets and in
 * regime breaks where the sample estimate is noisy.
 */
export function ledoitWolf(window: readonly Float64Array[], periodsPerYear = TRADING_DAYS_PER_YEAR): CovEstimate {
  const T = window.length;
  const p = window[0]?.length ?? 0;
  const means = new Float64Array(p);
  if (T < 2 || p === 0) {
    const cov = mat(p);
    for (let i = 0; i < p; i++) cov.data[i * p + i] = 1e-4;
    return { cov, shrinkage: 1, means };
  }
  for (const r of window) for (let i = 0; i < p; i++) means[i] = means[i]! + r[i]! / T;

  const X: Float64Array[] = window.map((r) => {
    const x = new Float64Array(p);
    for (let i = 0; i < p; i++) x[i] = r[i]! - means[i]!;
    return x;
  });
  const S = new Float64Array(p * p);
  for (const x of X) {
    for (let i = 0; i < p; i++) {
      const xi = x[i]!;
      for (let j = i; j < p; j++) S[i * p + j] = S[i * p + j]! + xi * x[j]!;
    }
  }
  for (let i = 0; i < p; i++) {
    for (let j = i; j < p; j++) {
      const v = S[i * p + j]! / T;
      S[i * p + j] = v;
      S[j * p + i] = v;
    }
  }
  let mu = 0;
  for (let i = 0; i < p; i++) mu += S[i * p + i]!;
  mu /= p;

  // d² = ||S − μI||²_F / p
  let d2 = 0;
  for (let i = 0; i < p; i++) {
    for (let j = 0; j < p; j++) {
      const v = S[i * p + j]! - (i === j ? mu : 0);
      d2 += v * v;
    }
  }
  d2 /= p;

  // b̄² = (1/T²) Σ_t ||x_t x_tᵀ − S||²_F / p
  let b2 = 0;
  for (const x of X) {
    let s = 0;
    for (let i = 0; i < p; i++) {
      const xi = x[i]!;
      for (let j = 0; j < p; j++) {
        const v = xi * x[j]! - S[i * p + j]!;
        s += v * v;
      }
    }
    b2 += s / p;
  }
  b2 /= T * T;
  const delta = d2 <= 0 ? 1 : Math.min(1, Math.max(0, Math.min(b2, d2) / d2));

  const cov = mat(p);
  for (let i = 0; i < p; i++) {
    for (let j = 0; j < p; j++) {
      const target = i === j ? mu : 0;
      cov.data[i * p + j] = (delta * target + (1 - delta) * S[i * p + j]!) * periodsPerYear;
    }
  }
  for (let i = 0; i < p; i++) means[i] = means[i]! * periodsPerYear;
  return { cov, shrinkage: delta, means };
}
