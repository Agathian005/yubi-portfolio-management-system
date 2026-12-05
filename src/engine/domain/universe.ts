import { cholesky, mat, set } from "../core/linalg";
import type { Rng } from "../core/rng";
import {
  ASSET_CLASSES,
  FACTORS,
  type Asset,
  type AssetClass,
  type Factor,
  type Universe,
} from "./types";

/**
 * Product archetypes. These describe *kinds* of instruments (the shape of a
 * real product shelf); every numeric parameter is re-drawn per seed so the
 * engine never sees the same market twice. `optional` products may be absent
 * from a generated shelf, so the engine must cope with missing asset classes.
 */
interface Archetype {
  id: string;
  name: string;
  assetClass: AssetClass;
  riskRating: number;
  tags: string[];
  drift: number;
  idioVol: number;
  loadings: Partial<Record<Factor, number>>;
  advDollars: number;
  halfSpreadBps: number;
  optional?: boolean;
  leverage?: { underlying: string; multiple: number; annualFee: number };
}

const ARCHETYPES: Archetype[] = [
  { id: "UST-S", name: "Short Treasury", assetClass: "GOV_BOND", riskRating: 1, tags: [], drift: 0.035, idioVol: 0.006, loadings: { RATES: 0.25 }, advDollars: 3e9, halfSpreadBps: 1 },
  { id: "UST-L", name: "Long Treasury", assetClass: "GOV_BOND", riskRating: 2, tags: [], drift: 0.04, idioVol: 0.015, loadings: { RATES: 1.1 }, advDollars: 2e9, halfSpreadBps: 1 },
  { id: "IG", name: "Investment-Grade Credit", assetClass: "CORP_BOND", riskRating: 2, tags: [], drift: 0.045, idioVol: 0.012, loadings: { RATES: 0.6, CREDIT: 0.5, EQUITY: 0.05 }, advDollars: 1.5e9, halfSpreadBps: 2 },
  { id: "HY", name: "High-Yield Credit", assetClass: "HY_BOND", riskRating: 3, tags: [], drift: 0.065, idioVol: 0.02, loadings: { CREDIT: 1.0, EQUITY: 0.25, RATES: 0.15 }, advDollars: 8e8, halfSpreadBps: 4, optional: true },
  { id: "PCRED", name: "Private Credit Interval Fund", assetClass: "CORP_BOND", riskRating: 3, tags: ["illiquid"], drift: 0.07, idioVol: 0.03, loadings: { CREDIT: 0.7, EQUITY: 0.1 }, advDollars: 4e6, halfSpreadBps: 25, optional: true },
  { id: "EQ-US", name: "US Large Cap", assetClass: "EQUITY_DEV", riskRating: 3, tags: [], drift: 0.1, idioVol: 0.03, loadings: { EQUITY: 1.0 }, advDollars: 2e10, halfSpreadBps: 1 },
  { id: "EQ-INTL", name: "Developed ex-US", assetClass: "EQUITY_DEV", riskRating: 3, tags: [], drift: 0.09, idioVol: 0.05, loadings: { EQUITY: 0.9, EM: 0.15 }, advDollars: 3e9, halfSpreadBps: 2 },
  { id: "EQ-ESG", name: "ESG Leaders", assetClass: "EQUITY_DEV", riskRating: 3, tags: ["esg"], drift: 0.095, idioVol: 0.04, loadings: { EQUITY: 0.95 }, advDollars: 1e9, halfSpreadBps: 2, optional: true },
  { id: "EQ-TECH", name: "Technology Sector", assetClass: "EQUITY_DEV", riskRating: 4, tags: ["sector"], drift: 0.12, idioVol: 0.12, loadings: { EQUITY: 1.25 }, advDollars: 5e9, halfSpreadBps: 1 },
  { id: "EQ-NRG", name: "Energy Sector", assetClass: "EQUITY_DEV", riskRating: 4, tags: ["sector", "fossil"], drift: 0.09, idioVol: 0.12, loadings: { EQUITY: 0.8, COMMODITY: 0.6 }, advDollars: 2e9, halfSpreadBps: 2, optional: true },
  { id: "EQ-EM", name: "Emerging Markets", assetClass: "EQUITY_EM", riskRating: 4, tags: [], drift: 0.105, idioVol: 0.06, loadings: { EQUITY: 0.85, EM: 1.0 }, advDollars: 2e9, halfSpreadBps: 3 },
  { id: "REIT", name: "Listed Real Estate", assetClass: "REAL_ESTATE", riskRating: 3, tags: ["property"], drift: 0.08, idioVol: 0.08, loadings: { EQUITY: 0.7, RATES: 0.4 }, advDollars: 1e9, halfSpreadBps: 2, optional: true },
  { id: "GOLD", name: "Gold", assetClass: "COMMODITY", riskRating: 3, tags: [], drift: 0.04, idioVol: 0.1, loadings: { COMMODITY: 0.25, RATES: 0.4 }, advDollars: 2e9, halfSpreadBps: 2 },
  { id: "OIL", name: "Crude Oil", assetClass: "COMMODITY", riskRating: 4, tags: ["fossil"], drift: 0.03, idioVol: 0.15, loadings: { COMMODITY: 1.2 }, advDollars: 1e9, halfSpreadBps: 4, optional: true },
  { id: "BTC", name: "Bitcoin Trust", assetClass: "ALTERNATIVE", riskRating: 5, tags: ["crypto", "complex"], drift: 0.15, idioVol: 0.2, loadings: { CRYPTO: 1.0, EQUITY: 0.35 }, advDollars: 1e9, halfSpreadBps: 8, optional: true },
  { id: "EQ-3X", name: "3x Leveraged US Equity", assetClass: "ALTERNATIVE", riskRating: 5, tags: ["leveraged", "complex"], drift: 0, idioVol: 0, loadings: {}, advDollars: 5e8, halfSpreadBps: 5, optional: true, leverage: { underlying: "EQ-US", multiple: 3, annualFee: 0.0095 } },
];

const BASE_FACTOR_VOLS: Record<Factor, number> = {
  EQUITY: 0.15,
  RATES: 0.06,
  CREDIT: 0.05,
  COMMODITY: 0.22,
  EM: 0.12,
  CRYPTO: 0.6,
};

// FACTORS order: EQUITY, RATES, CREDIT, COMMODITY, EM, CRYPTO
const BASE_FACTOR_CORR = [
  [1.0, -0.2, 0.5, 0.25, 0.3, 0.2],
  [-0.2, 1.0, -0.1, -0.1, -0.1, 0.0],
  [0.5, -0.1, 1.0, 0.2, 0.25, 0.1],
  [0.25, -0.1, 0.2, 1.0, 0.25, 0.1],
  [0.3, -0.1, 0.25, 0.25, 1.0, 0.1],
  [0.2, 0.0, 0.1, 0.1, 0.1, 1.0],
];

function jiggle(rng: Rng, x: number, pct: number): number {
  return x * rng.uniform(1 - pct, 1 + pct);
}

/** Make a symmetric correlation-like matrix positive definite by shrinking to identity. */
export function repairCorrelation(c: number[][]): number[][] {
  const n = c.length;
  for (let k = 0; k < 20; k++) {
    const alpha = k === 0 ? 0 : Math.min(1, 0.05 * k);
    const m = mat(n);
    const out: number[][] = [];
    for (let i = 0; i < n; i++) {
      out.push([]);
      for (let j = 0; j < n; j++) {
        const v = i === j ? 1 : (1 - alpha) * (c[i]?.[j] ?? 0);
        (out[i] as number[]).push(v);
        set(m, i, j, v);
      }
    }
    try {
      cholesky(m);
      return out;
    } catch {
      /* shrink further */
    }
  }
  return c.map((row, i) => row.map((_, j) => (i === j ? 1 : 0)));
}

/**
 * Build a product universe from the built-in archetypes, with each product's parameters varied by the seed.
 * Optional products are dropped at random unless `includeAllOptional` is set.
 */
export function generateUniverse(rng: Rng, opts: { includeAllOptional?: boolean } = {}): Universe {
  const assets: Asset[] = [];
  for (const a of ARCHETYPES) {
    if (a.optional && !opts.includeAllOptional && rng.bool(0.2)) continue;
    const loadings: Partial<Record<Factor, number>> = {};
    for (const [f, v] of Object.entries(a.loadings)) loadings[f as Factor] = jiggle(rng, v, 0.15);
    const asset: Asset = {
      id: a.id,
      name: a.name,
      assetClass: a.assetClass,
      riskRating: a.riskRating,
      tags: [...a.tags],
      initialPrice: Math.round(rng.uniform(20, 400) * 100) / 100,
      advDollars: Math.round(jiggle(rng, a.advDollars, 0.5)),
      halfSpreadBps: a.halfSpreadBps,
      drift: a.drift + rng.uniform(-0.015, 0.015),
      idioVol: jiggle(rng, a.idioVol, 0.2),
      loadings,
    };
    if (a.leverage) asset.leverage = { ...a.leverage };
    assets.push(asset);
  }
  // A leveraged product without its underlying is meaningless: drop it.
  const ids = new Set(assets.map((a) => a.id));
  const shelf = assets.filter((a) => !a.leverage || ids.has(a.leverage.underlying));

  const factorVols = {} as Record<Factor, number>;
  for (const f of FACTORS) factorVols[f] = jiggle(rng, BASE_FACTOR_VOLS[f], 0.2);
  const perturbed = BASE_FACTOR_CORR.map((row, i) =>
    row.map((v, j) => (i === j ? 1 : v)),
  );
  for (let i = 0; i < FACTORS.length; i++) {
    for (let j = i + 1; j < FACTORS.length; j++) {
      const v = Math.max(-0.9, Math.min(0.9, (perturbed[i]?.[j] ?? 0) + rng.uniform(-0.1, 0.1)));
      (perturbed[i] as number[])[j] = v;
      (perturbed[j] as number[])[i] = v;
    }
  }

  return {
    assets: shelf,
    cashYield: Math.round(rng.uniform(0.02, 0.045) * 10_000) / 10_000,
    factorVols,
    factorCorr: repairCorrelation(perturbed),
  };
}

/** Input data (a universe or client file) is malformed. The message names the bad record and field. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Check a universe loaded from JSON: ids, classes, ratings, prices and the factor model. Returns it unchanged,
 * or throws ValidationError.
 */
export function validateUniverse(u: Universe): Universe {
  if (!u || !Array.isArray(u.assets) || u.assets.length === 0) throw new ValidationError("universe.assets must be a non-empty array");
  const ids = new Set<string>();
  for (const a of u.assets) {
    if (typeof a.id !== "string" || !/^[A-Z0-9-]{1,16}$/.test(a.id)) throw new ValidationError(`invalid asset id ${a.id}`);
    if (ids.has(a.id)) throw new ValidationError(`duplicate asset id ${a.id}`);
    ids.add(a.id);
    if (!ASSET_CLASSES.includes(a.assetClass)) throw new ValidationError(`${a.id}: unknown asset class ${a.assetClass}`);
    if (!Number.isInteger(a.riskRating) || a.riskRating < 1 || a.riskRating > 5) throw new ValidationError(`${a.id}: riskRating must be 1..5`);
    if (!(a.initialPrice > 0) || !Number.isFinite(a.initialPrice)) throw new ValidationError(`${a.id}: initialPrice must be > 0`);
    if (!(a.advDollars > 0)) throw new ValidationError(`${a.id}: advDollars must be > 0`);
    if (!(a.halfSpreadBps >= 0) || !Number.isInteger(a.halfSpreadBps)) throw new ValidationError(`${a.id}: halfSpreadBps must be a non-negative integer`);
    if (!Number.isFinite(a.drift) || !(a.idioVol >= 0)) throw new ValidationError(`${a.id}: drift/idioVol invalid`);
    if (!Array.isArray(a.tags)) throw new ValidationError(`${a.id}: tags must be an array`);
    for (const [f, v] of Object.entries(a.loadings ?? {})) {
      if (!FACTORS.includes(f as Factor) || !Number.isFinite(v)) throw new ValidationError(`${a.id}: bad loading ${f}`);
    }
  }
  for (const a of u.assets) {
    if (a.leverage && !ids.has(a.leverage.underlying)) throw new ValidationError(`${a.id}: leveraged underlying ${a.leverage.underlying} missing`);
  }
  if (!(u.cashYield >= 0 && u.cashYield < 0.5)) throw new ValidationError("cashYield must be in [0, 0.5)");
  for (const f of FACTORS) if (!(u.factorVols?.[f] > 0)) throw new ValidationError(`factorVols.${f} must be > 0`);
  if (!Array.isArray(u.factorCorr) || u.factorCorr.length !== FACTORS.length) throw new ValidationError("factorCorr must be FACTORS x FACTORS");
  u.factorCorr = repairCorrelation(u.factorCorr);
  return u;
}
