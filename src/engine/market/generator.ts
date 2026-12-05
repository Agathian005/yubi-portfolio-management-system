import { cholesky, get, mat, set, type Mat } from "../core/linalg";
import { dollarsToPriceCents, MILLI_PER_SHARE } from "../core/money";
import type { Rng } from "../core/rng";
import { TRADING_DAYS_PER_YEAR } from "../core/stats";
import { repairCorrelation } from "../domain/universe";
import { FACTORS, type Asset, type Factor, type MarketDay, type Regime, type Universe } from "../domain/types";

/** A scripted market event: a crash, a relief rally, or a trading halt on one asset. */
export interface ShockEvent {
  day: number;
  kind: "CRASH" | "HALT" | "RALLY";
  assetId?: string;
  duration?: number;
  magnitude?: number;
  label: string;
}

/** How to generate the market path for a run. */
export interface MarketConfig {
  days: number;
  warmupDays: number;
  /** Stress multiplier (1 = normal): scales crash count/size and crisis probability. */
  stress: number;
  startDate: string;
  /** Explicit shocks (tests / adversarial scenarios). If omitted they are generated. */
  shocks?: ShockEvent[];
}

interface RegimeSpec {
  volMult: number;
  corrBoost: number;
  drift: Partial<Record<Factor, number>>;
  advMult: number;
}

const REGIMES: Record<Regime, RegimeSpec> = {
  CALM: { volMult: 1, corrBoost: 0, drift: {}, advMult: 1 },
  STRESSED: { volMult: 1.5, corrBoost: 0.25, drift: { EQUITY: -0.08, CREDIT: -0.04, RATES: 0.03, EM: -0.04, CRYPTO: -0.15 }, advMult: 0.7 },
  CRISIS: { volMult: 2.5, corrBoost: 0.5, drift: { EQUITY: -0.35, CREDIT: -0.18, EM: -0.15, RATES: 0.08, CRYPTO: -0.5, COMMODITY: -0.1 }, advMult: 0.4 },
};


/**
 * Daily regime transition probabilities. Calibrated so that at stress = 1 the
 * unconditional mix is ≈ 90% calm / 8% stressed / 1–2% crisis with crises lasting
 * ~2–4 weeks; `stress` scales entry into bad regimes up and exit down.
 */
function transitionRow(from: Regime, stress: number): number[] {
  const s = Math.max(0.25, stress);
  switch (from) {
    case "CALM": {
      const toS = 0.004 * s;
      const toC = 0.0005 * s;
      return [1 - toS - toC, toS, toC];
    }
    case "STRESSED": {
      const toCalm = 0.04 / s;
      const toC = 0.003 * s;
      return [toCalm, 1 - toCalm - toC, toC];
    }
    case "CRISIS": {
      const toCalm = 0.01 / s;
      const toS = 0.08 / s;
      return [toCalm, toS, 1 - toCalm - toS];
    }
  }
}

const RISKY = new Set<Factor>(["EQUITY", "CREDIT", "COMMODITY", "EM", "CRYPTO"]);

function regimeCholesky(u: Universe, regime: Regime): Mat {
  const spec = REGIMES[regime];
  const k = FACTORS.length;
  const corr = u.factorCorr.map((row) => [...row]);
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      if (i === j) continue;
      const fi = FACTORS[i]!;
      const fj = FACTORS[j]!;
      const c = corr[i]?.[j] ?? 0;
      if (RISKY.has(fi) && RISKY.has(fj)) corr[i]![j] = c + spec.corrBoost * (1 - c);
      else if ((fi === "RATES" && fj === "EQUITY") || (fi === "EQUITY" && fj === "RATES")) {
        corr[i]![j] = Math.max(-0.9, c - spec.corrBoost * 0.3);
      }
    }
  }
  const fixed = repairCorrelation(corr);
  const cov = mat(k);
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      const vi = u.factorVols[FACTORS[i]!] * spec.volMult;
      const vj = u.factorVols[FACTORS[j]!] * spec.volMult;
      set(cov, i, j, ((fixed[i]?.[j] ?? 0) * vi * vj) / TRADING_DAYS_PER_YEAR);
    }
  }
  return cholesky(cov);
}

/** Weekday calendar starting at `start` (ISO date); negative offsets go backwards. */
export function businessDates(start: string, before: number, after: number): string[] {
  const out: string[] = [];
  const back: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const cur = new Date(d);
  while (back.length < before) {
    cur.setUTCDate(cur.getUTCDate() - 1);
    const wd = cur.getUTCDay();
    if (wd !== 0 && wd !== 6) back.push(cur.toISOString().slice(0, 10));
  }
  out.push(...back.reverse());
  const fwd = new Date(d);
  while (fwd.getUTCDay() === 0 || fwd.getUTCDay() === 6) fwd.setUTCDate(fwd.getUTCDate() + 1);
  while (out.length < before + after) {
    const wd = fwd.getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(fwd.toISOString().slice(0, 10));
    fwd.setUTCDate(fwd.getUTCDate() + 1);
  }
  return out;
}

/**
 * Draw the run's crashes, relief rallies and halts. Count and size scale with `stress`; none land in the first
 * or last 20 days.
 */
export function generateShocks(rng: Rng, assets: Asset[], days: number, stress: number): ShockEvent[] {
  const shocks: ShockEvent[] = [];
  const lo = Math.min(20, Math.floor(days / 4));
  const hi = Math.max(lo + 1, days - 20);
  // 0–2 crashes per two years at stress 1; most are followed by a partial relief rally.
  const crashes = Math.max(0, Math.round(stress * rng.uniform(0, 1.6) * (days / 504)));
  for (let i = 0; i < crashes; i++) {
    const day = rng.int(lo, hi);
    const magnitude = -rng.uniform(0.03, 0.07) * Math.max(0.5, stress);
    shocks.push({ day, kind: "CRASH", magnitude, label: `Equity crash ${(magnitude * 100).toFixed(1)}%` });
    if (rng.bool(0.7) && day + 5 < days) {
      const rally = -magnitude * rng.uniform(0.3, 0.7);
      shocks.push({ day: Math.min(days - 1, day + rng.int(5, 30)), kind: "RALLY", magnitude: rally, label: `Relief rally +${(rally * 100).toFixed(1)}%` });
    }
  }
  const halts = Math.max(0, Math.round(stress * rng.int(2, 4)));
  for (let i = 0; i < halts && assets.length > 0; i++) {
    const a = rng.pick(assets);
    const duration = rng.int(1, 5);
    shocks.push({ day: rng.int(0, Math.max(0, days - 1)), kind: "HALT", assetId: a.id, duration, label: `${a.id} halted ${duration}d` });
  }
  return shocks.sort((x, y) => x.day - y.day);
}

/** How each factor moves on a crash (or rally) of size 1 in equities. Rates rally on a crash. */
const CRASH_LOADINGS: Record<Factor, number> = { EQUITY: 1, RATES: -0.15, CREDIT: 0.35, COMMODITY: 0, EM: 0.8, CRYPTO: 1.5 };

/**
 * A full simulated market: warm-up history (for covariance estimation) plus the
 * simulation horizon. Index 0 of the arrays is the first warm-up day; sim day t
 * lives at index warmupDays + t.
 */
export class MarketPath {
  readonly assets: Asset[];
  readonly assetIndex: Map<string, number>;
  readonly days: number;
  readonly warmup: number;
  readonly dates: string[];
  readonly regimes: Regime[] = [];
  readonly logReturns: Float64Array[] = [];
  readonly prices: Float64Array[] = [];
  readonly halted: boolean[][] = [];
  readonly shocks: ShockEvent[];
  readonly cashYield: number;

  constructor(universe: Universe, rng: Rng, cfg: MarketConfig) {
    this.assets = universe.assets;
    this.assetIndex = new Map(this.assets.map((a, i) => [a.id, i]));
    this.days = cfg.days;
    this.warmup = cfg.warmupDays;
    this.cashYield = universe.cashYield;
    this.dates = businessDates(cfg.startDate, cfg.warmupDays, cfg.days);
    this.shocks = cfg.shocks ?? generateShocks(rng.fork("shocks"), this.assets, cfg.days, cfg.stress);
    this.simulate(universe, rng.fork("paths"), cfg.stress);
  }

  private simulate(u: Universe, rng: Rng, stress: number): void {
    const n = this.assets.length;
    const k = FACTORS.length;
    const total = this.warmup + this.days;
    const chol: Record<Regime, Mat> = {
      CALM: regimeCholesky(u, "CALM"),
      STRESSED: regimeCholesky(u, "STRESSED"),
      CRISIS: regimeCholesky(u, "CRISIS"),
    };
    const crashByDay = new Map<number, number>();
    for (const s of this.shocks) {
      if (s.kind === "CRASH" || s.kind === "RALLY") crashByDay.set(s.day, (crashByDay.get(s.day) ?? 0) + (s.magnitude ?? 0));
    }

    let regime: Regime = "CALM";
    let prev = new Float64Array(n);
    for (let i = 0; i < n; i++) prev[i] = this.assets[i]!.initialPrice;
    const z = new Float64Array(k);
    const f = new Float64Array(k);

    for (let t = 0; t < total; t++) {
      const simDay = t - this.warmup;
      const jump = crashByDay.get(simDay) ?? 0;
      if (t > 0) {
        const row = transitionRow(regime, stress);
        const u01 = rng.next();
        regime = u01 < row[0]! ? "CALM" : u01 < row[0]! + row[1]! ? "STRESSED" : "CRISIS";
      }
      if (jump < 0) regime = "CRISIS";
      this.regimes.push(regime);
      const spec = REGIMES[regime];
      const L = chol[regime];
      for (let j = 0; j < k; j++) z[j] = rng.studentT(5);
      for (let i = 0; i < k; i++) {
        let s = 0;
        for (let j = 0; j <= i; j++) s += get(L, i, j) * z[j]!;
        f[i] = s;
      }
      // Crash/rally day: a deterministic factor jump on top of the stochastic draw.
      if (jump !== 0) FACTORS.forEach((fac, j) => (f[j] = f[j]! + jump * CRASH_LOADINGS[fac]));

      const ret = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const a = this.assets[i]!;
        if (a.leverage) continue;
        let r = a.drift / TRADING_DAYS_PER_YEAR;
        let sys = 0;
        let factorVar = 0;
        for (let j = 0; j < k; j++) {
          const fac = FACTORS[j]!;
          const b = a.loadings[fac] ?? 0;
          if (b === 0) continue;
          r += (b * (spec.drift[fac] ?? 0)) / TRADING_DAYS_PER_YEAR;
          sys += b * f[j]!;
          const fv = (u.factorVols[fac] * spec.volMult) ** 2 / TRADING_DAYS_PER_YEAR;
          factorVar += b * b * fv;
        }
        const idio = (a.idioVol * Math.sqrt(spec.volMult)) / Math.sqrt(TRADING_DAYS_PER_YEAR);
        const totalVar = factorVar + idio * idio;
        ret[i] = r - 0.5 * totalVar + sys + idio * rng.studentT(5);
      }
      for (let i = 0; i < n; i++) {
        const a = this.assets[i]!;
        if (!a.leverage) continue;
        const ui = this.assetIndex.get(a.leverage.underlying)!;
        const simple = Math.expm1(ret[ui]!);
        const lev = Math.max(-0.95, a.leverage.multiple * simple - a.leverage.annualFee / TRADING_DAYS_PER_YEAR);
        ret[i] = Math.log1p(lev);
      }

      const px = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const r = t === 0 ? 0 : ret[i]!;
        ret[i] = r;
        // Price floor of one cent: an instrument never trades at zero.
        px[i] = Math.max(0.01, prev[i]! * Math.exp(r));
      }
      this.logReturns.push(ret);
      this.prices.push(px);
      prev = px;
    }

    // Rebase so the first *simulation* day trades at the archetype's initial price.
    const base = this.prices[this.warmup]!;
    const factor = new Float64Array(n);
    for (let i = 0; i < n; i++) factor[i] = this.assets[i]!.initialPrice / base[i]!;
    for (const px of this.prices) for (let i = 0; i < n; i++) px[i] = Math.max(0.01, px[i]! * factor[i]!);

    for (let d = 0; d < this.days; d++) this.halted.push(new Array<boolean>(n).fill(false));
    for (const s of this.shocks) {
      if (s.kind !== "HALT" || !s.assetId) continue;
      const i = this.assetIndex.get(s.assetId);
      if (i === undefined) continue;
      for (let d = s.day; d < Math.min(this.days, s.day + (s.duration ?? 1)); d++) this.halted[d]![i] = true;
    }
  }

  /** Snapshot for simulation day t (0-based). */
  day(t: number): MarketDay {
    const idx = this.warmup + t;
    const prices = this.prices[idx]!;
    const advMult = REGIMES[this.regimes[idx]!].advMult;
    return {
      date: this.dates[idx]!,
      priceCents: Array.from(prices, (p) => dollarsToPriceCents(p)),
      halted: this.halted[t]!,
      advShares: this.assets.map((a, i) => Math.floor(((a.advDollars * advMult) / prices[i]!) * MILLI_PER_SHARE)),
    };
  }

  /** Trailing log-returns window ending at sim day t (inclusive), oldest first. */
  window(t: number, lookback: number): Float64Array[] {
    const end = this.warmup + t + 1;
    const start = Math.max(1, end - lookback);
    return this.logReturns.slice(start, end);
  }

}
