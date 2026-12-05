import { portfolioVol } from "../core/linalg";
import { ratioWithinBps } from "../core/money";
import { groupOf, groupValues } from "../domain/mandate";
import { GROUPS, type Client, type Mandate } from "../domain/types";
import { optimize, type OptimizeResult } from "../optimizer/mvo";
import type { PolytopeSpec } from "../optimizer/projection";
import { viewOf, type PortfolioView } from "../sim/portfolio";
import type { World } from "../sim/world";
import { DAILY_COST_HEADROOM_BPS } from "./compliance";

/**
 * Targets sit this far inside every hard limit. Compliance measures limits
 * against NAV less the day's cost headroom, so the margin must exceed that
 * headroom or targets at a cap would be resized; twice the headroom leaves room
 * for intraday drift as well.
 */
export const LIMIT_MARGIN = (2 * DAILY_COST_HEADROOM_BPS) / 10_000;
/**
 * Targets aim for 97% of the volatility cap. Compliance allows the cap itself
 * and the auditor allows the cap plus 0.01%, so a target can never trip either.
 */
const VOL_MARGIN = 0.97;
const DRIFT_TRIGGER = 0.05;
const REVIEW_EVERY = 21;
const TURNOVER_AVERSION = 1.0;
const CASH_FLOOR_MARGIN = 0.005;

/** The weights the portfolio manager wants for an account, with the view of the account they were computed from. */
export interface TargetDecision {
  weights: Float64Array;
  view: PortfolioView;
}

/** Rebalance counts by reason, optimizer timings in ms, and how often a target was infeasible. */
export interface PmStats {
  rebalances: number;
  byReason: Record<string, number>;
  solveMs: number[];
  infeasible: number;
}

/**
 * Portfolio manager: decides *when* to rebalance (event triggers) and *what*
 * to hold (constrained mean–variance). It has no authority to trade; it only
 * proposes targets that the Trader converts to orders for Compliance.
 */
export class PortfolioManagerAgent {
  private readonly lastTarget = new Map<string, Float64Array>();
  private readonly lastMandateVersion = new Map<string, number>();
  /** Initial-funding solves keyed by their inputs: on day 0 many clients pose the identical problem. */
  private readonly fundingSolves = new Map<string, OptimizeResult | null>();
  private fundingDay = -1;
  readonly stats: PmStats = { rebalances: 0, byReason: {}, solveMs: [], infeasible: 0 };

  constructor(private readonly world: World) {}

  /** Reasons a review is needed today, or null. */
  trigger(client: Client, clientIndex: number, day: number, mandate: Mandate, view: PortfolioView): string | null {
    const n = this.world.assets.length;
    if (!this.lastTarget.has(client.id)) return "initial funding";
    if (this.lastMandateVersion.get(client.id) !== mandate.version) return "mandate revised";
    if (view.reserved > 0 && view.cash < view.reserved) return "raise cash for withdrawal";
    for (let i = 0; i < n; i++) {
      const a = this.world.assets[i]!;
      if (view.values[i]! > 0 && !mandate.eligible[a.id] && !this.world.isHalted(a.id)) return "unsuitable holding";
      if (!ratioWithinBps(view.values[i]!, Math.max(1, view.investable), mandate.maxAssetWeightBps[a.id] ?? 0) && !this.world.isHalted(a.id)) {
        return "concentration drift";
      }
    }
    const groups = groupValues(this.world.assets, (_, i) => view.values[i]!);
    for (const g of GROUPS) {
      if (!ratioWithinBps(groups[g], Math.max(1, view.investable), mandate.groupBands[g].maxBps)) return "group drift";
    }
    const cashW = view.weights[n]!;
    if (cashW < mandate.minCashBps / 10_000) return "cash below floor";
    const model = this.world.risk;
    if (model && portfolioVol(model.cov, view.weights) > mandate.volCap) return "ex-ante vol above cap";
    const target = this.lastTarget.get(client.id)!;
    let drift = 0;
    for (let i = 0; i <= n; i++) drift = Math.max(drift, Math.abs(view.weights[i]! - target[i]!));
    if (drift > DRIFT_TRIGGER) return "weight drift";
    if ((day + clientIndex) % REVIEW_EVERY === 0) return "scheduled review";
    return null;
  }

  /**
   * Decide whether this account needs rebalancing today and, if so, its target weights. Returns null when
   * nothing triggers a rebalance (drift, a new mandate, a limit to cure, or a scheduled review).
   */
  decide(client: Client, clientIndex: number, day: number, mandate: Mandate): TargetDecision | null {
    const view = viewOf(this.world, client.id);
    const reason = this.trigger(client, clientIndex, day, mandate, view);
    if (!reason) return null;
    this.lastMandateVersion.set(client.id, mandate.version);
    this.stats.rebalances++;
    this.stats.byReason[reason] = (this.stats.byReason[reason] ?? 0) + 1;

    const n = this.world.assets.length;
    if (view.investable <= 0 || !this.world.risk) {
      const w = new Float64Array(n + 1);
      w[n] = 1;
      for (let i = 0; i < n; i++) if (this.world.isHalted(this.world.assets[i]!.id)) w[i] = view.weights[i]!;
      this.lastTarget.set(client.id, w);
      return { weights: w, view };
    }

    const spec = this.buildSpec(mandate, view);
    const first = !this.lastTarget.has(client.id);
    const anchor = first ? view.weights : this.anchor(view.weights, this.lastTarget.get(client.id)!);
    const t0 = performance.now();
    const result = first ? this.solveFunding(day, spec, anchor, mandate) : this.solve(spec, anchor, mandate, TURNOVER_AVERSION);
    this.stats.solveMs.push(performance.now() - t0);
    const weights = result ? Float64Array.from(result.weights) : view.weights;
    this.lastTarget.set(client.id, Float64Array.from(weights));
    return { weights, view };
  }

  private solve(spec: PolytopeSpec, anchor: Float64Array, mandate: Mandate, turnoverAversion: number): OptimizeResult | null {
    const model = this.world.risk!;
    try {
      return optimize({
        mu: model.mu,
        cov: model.cov,
        covMaxEigen: model.covMaxEigen,
        current: anchor,
        spec,
        riskAversion: mandate.riskAversion,
        turnoverAversion,
        volCap: mandate.volCap * VOL_MARGIN,
      });
    } catch {
      this.stats.infeasible++;
      return null;
    }
  }

  /** First solve for an account (no turnover penalty). Identical inputs on the same day reuse the result. */
  private solveFunding(day: number, spec: PolytopeSpec, anchor: Float64Array, mandate: Mandate): OptimizeResult | null {
    if (day !== this.fundingDay) {
      this.fundingDay = day;
      this.fundingSolves.clear();
    }
    const key = [spec.lower, spec.upper, spec.groupLo, spec.groupHi, anchor, [mandate.riskAversion, mandate.volCap]].map((xs) => Array.from(xs).join(",")).join("|");
    if (!this.fundingSolves.has(key)) this.fundingSolves.set(key, this.solve(spec, anchor, mandate, 0));
    return this.fundingSolves.get(key)!;
  }

  /** Turnover anchor: current holdings with excess cash notionally invested per last policy. */
  private anchor(current: Float64Array, last: Float64Array): Float64Array {
    const n = current.length - 1;
    const excess = Math.max(0, current[n]! - last[n]!);
    const lastRisky = 1 - last[n]!;
    const a = Float64Array.from(current);
    if (excess > 0 && lastRisky > 1e-9) {
      for (let i = 0; i < n; i++) a[i] = a[i]! + (excess * last[i]!) / lastRisky;
      a[n] = a[n]! - excess;
    }
    return a;
  }

  /**
   * Turn a mandate into the optimizer's constraint polytope: per-asset caps (zero where ineligible, held to
   * current weight while halted), group bands, and the cash floor.
   */
  buildSpec(mandate: Mandate, view: PortfolioView): PolytopeSpec {
    const n = this.world.assets.length;
    const lower = new Float64Array(n + 1);
    const upper = new Float64Array(n + 1);
    const group = new Int32Array(n + 1);
    const G = GROUPS.length + 1; // + cash group
    const groupLo = new Float64Array(G);
    const groupHi = new Float64Array(G);
    for (let i = 0; i < n; i++) {
      const a = this.world.assets[i]!;
      const cur = Math.max(0, view.weights[i]!);
      group[i] = GROUPS.indexOf(groupOf(a));
      if (this.world.isHalted(a.id)) {
        lower[i] = cur;
        upper[i] = cur;
        continue;
      }
      let ub = mandate.eligible[a.id] ? ((mandate.maxAssetWeightBps[a.id] ?? 0) / 10_000) * (1 - LIMIT_MARGIN) : 0;
      if (mandate.buyFrozen) ub = Math.min(ub, cur);
      upper[i] = ub;
    }
    group[n] = GROUPS.length;
    for (let g = 0; g < GROUPS.length; g++) {
      const band = mandate.groupBands[GROUPS[g]!];
      groupLo[g] = band.minBps / 10_000;
      groupHi[g] = (band.maxBps / 10_000) * (1 - LIMIT_MARGIN);
    }
    // Cash: the floor plus half a percent so ordinary drift does not breach it; may hold up to 100%.
    let cashLo = Math.min(1, mandate.minCashBps / 10_000 + CASH_FLOOR_MARGIN);
    // Feasibility repair: frozen (halted) positions can make bands unattainable.
    const fixed = new Float64Array(G);
    for (let i = 0; i < n; i++) fixed[group[i]!] = fixed[group[i]!]! + lower[i]!;
    for (let g = 0; g < GROUPS.length; g++) {
      groupHi[g] = Math.max(groupHi[g]!, fixed[g]!);
      groupLo[g] = Math.min(groupLo[g]!, groupHi[g]!);
    }
    let fixedTotal = 0;
    for (let g = 0; g < GROUPS.length; g++) fixedTotal += Math.max(groupLo[g]!, fixed[g]!);
    cashLo = Math.max(0, Math.min(cashLo, 1 - fixedTotal));
    lower[n] = cashLo;
    upper[n] = 1;
    groupLo[GROUPS.length] = cashLo;
    groupHi[GROUPS.length] = 1;
    return { lower, upper, group, groupLo, groupHi };
  }
}
