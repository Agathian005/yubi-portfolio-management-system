import { get, mat, matVec, maxEigen, set, type Mat } from "../core/linalg";
import { ledoitWolf } from "../optimizer/covariance";
import type { World } from "../sim/world";

/** The day's shared risk model, read by the portfolio manager, compliance and the auditor. */
export interface RiskModel {
  /** Annualised covariance over assets + cash (cash is the last index, zero variance). */
  cov: Mat;
  /** Largest eigenvalue of cov (the optimizer's step size depends on it). */
  covMaxEigen: number;
  /** Expected annual returns over assets + cash. */
  mu: Float64Array;
}

const LOOKBACK = 126;
const DELTA = 2.5; // market risk-aversion for implied equilibrium returns
const MOMENTUM_SCALE = 0.015;
/** Drawdown overlay: de-risk at this fraction of the client's tolerance, and release (hysteresis) at the second. */
const DE_RISK_ON = 0.7;
const DE_RISK_OFF = 0.35;

/**
 * Risk desk: rolling Ledoit–Wolf covariance, equilibrium-plus-momentum return
 * forecasts, and the per-client drawdown overlay (de-risk when the client's
 * time-weighted drawdown approaches their stated tolerance; hysteresis on exit).
 */
export class RiskAgent {
  private readonly peak = new Map<string, number>();
  private readonly deRisk = new Map<string, boolean>();

  constructor(private readonly world: World) {}

  /** Re-estimate today's risk model from the trailing return window, and update each client's drawdown de-risk flag. */
  update(day: number): void {
    const est = ledoitWolf(this.world.market.window(day, LOOKBACK));
    const n = this.world.assets.length;
    const cov = mat(n + 1);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) set(cov, i, j, get(est.cov, i, j));
    const vols = new Float64Array(n);
    for (let i = 0; i < n; i++) vols[i] = Math.sqrt(Math.max(1e-12, get(est.cov, i, i)));

    // Implied equilibrium excess returns π = δ Σ w_eq with inverse-vol w_eq (no hand-set views).
    const wEq = new Float64Array(n + 1);
    let s = 0;
    for (let i = 0; i < n; i++) s += 1 / vols[i]!;
    for (let i = 0; i < n; i++) wEq[i] = 1 / vols[i]! / s;
    const rf = this.world.market.cashYield;
    const pi = new Float64Array(n + 1);
    matVec(cov, wEq, pi);
    const mu = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      // Time-series momentum tilt: trailing Sharpe, clamped, small scale.
      const trailing = est.means[i]!;
      const z = Math.max(-2, Math.min(2, trailing / vols[i]!));
      mu[i] = rf + DELTA * pi[i]! + MOMENTUM_SCALE * z;
    }
    mu[n] = rf;
    this.world.risk = { cov, covMaxEigen: maxEigen(cov), mu };
  }

  /** Feed today's time-weighted performance index; returns current overlay state. */
  observe(clientId: string, perfIndex: number, tolerance: number): { deRisk: boolean; drawdown: number; toggled: boolean } {
    const peak = Math.max(this.peak.get(clientId) ?? perfIndex, perfIndex);
    this.peak.set(clientId, peak);
    const dd = peak > 0 ? 1 - perfIndex / peak : 0;
    const was = this.deRisk.get(clientId) ?? false;
    let now = was;
    if (!was && dd >= DE_RISK_ON * tolerance) now = true;
    else if (was && dd <= DE_RISK_OFF * tolerance) now = false;
    this.deRisk.set(clientId, now);
    return { deRisk: now, drawdown: dd, toggled: now !== was };
  }

  /** True while the client's drawdown overlay is on (it switches on near the tolerance and off after recovery). */
  isDeRisked(clientId: string): boolean {
    return this.deRisk.get(clientId) ?? false;
  }
}
