import { weightToBps, type Bps, type Cents } from "../core/money";
import { CLASS_GROUP, GROUPS, type AccountType, type Asset, type Group, type GroupBand, type Mandate } from "./types";

/** The mutable part of a client's profile (changes through life events). */
export interface ProfileState {
  clientId: string;
  age: number;
  accountType: AccountType;
  riskScore: number;
  horizonYears: number;
  sophisticated: boolean;
  exclusions: { tags: string[]; assetIds: string[] };
  kycValid: boolean;
  drawdownTolerance: number;
}

/** Facts about the account, rather than the client, that a mandate depends on. */
export interface MandateContext {
  day: number;
  version: number;
  /** Fraction of NAV needed for withdrawals over the liquidity horizon. */
  liquidityNeed: number;
  /** Drawdown overlay active: tighten risk. */
  deRisk: boolean;
}

const VOL_CAP = [0.04, 0.07, 0.11, 0.15, 0.2];
const RISK_AVERSION = [24, 12, 7, 4, 2.5];
const EQUITY_MAX: Bps[] = [0, 2500, 5000, 7500, 9000];
const REAL_MAX: Bps[] = [0, 500, 1000, 1500, 2000];

/** Effective maximum product risk rating the client may buy. */
export function maxAssetRiskFor(p: Pick<ProfileState, "riskScore" | "horizonYears">): number {
  let r = p.riskScore;
  if (p.horizonYears < 2) r = Math.min(r, 2);
  if (p.horizonYears < 1) r = 1;
  return r;
}

/**
 * Suitability rules (FINRA 2111 / MiFID II style), first match wins. Returns
 * null when the product is suitable, otherwise the reason it is not.
 */
export function unsuitabilityReason(asset: Asset, p: ProfileState): string | null {
  const maxRisk = maxAssetRiskFor(p);
  if (asset.riskRating > maxRisk) return `risk rating ${asset.riskRating} > client max ${maxRisk}`;
  const excluded = exclusionReason(asset, p);
  if (excluded) return excluded;
  if (asset.tags.includes("complex") && !(p.sophisticated && p.riskScore >= 5 && p.horizonYears >= 5)) {
    return "complex product requires sophisticated investor, risk 5, horizon >= 5y";
  }
  if (asset.tags.includes("leveraged") && p.accountType === "RETIREMENT") return "leveraged products barred in retirement accounts";
  if (asset.tags.includes("illiquid") && p.horizonYears < 5) return "illiquid product requires horizon >= 5y";
  return null;
}

/** Why the client's own exclusions rule this product out, or null if they do not. */
export function exclusionReason(asset: Asset, p: Pick<ProfileState, "exclusions">): string | null {
  if (p.exclusions.assetIds.includes(asset.id)) return "client excluded this product";
  const tag = asset.tags.find((t) => p.exclusions.tags.includes(t));
  return tag ? `client excludes '${tag}' products` : null;
}

function assetWeightCap(asset: Asset): Bps {
  if (asset.tags.includes("complex")) return 500;
  if (asset.tags.includes("illiquid")) return 1000;
  if (asset.tags.includes("sector")) return 1500;
  if (asset.assetClass === "GOV_BOND") return 6000;
  return 2500;
}

/** Cash floor: upcoming withdrawals plus 1% of NAV, and never below 1%. */
export function minCashBpsFor(liquidityNeed: number): Bps {
  return Math.min(10_000, Math.max(100, weightToBps(liquidityNeed) + 100));
}

/**
 * Build the client's mandate (their investment policy) from their profile: which products they may hold, how
 * much of each, group bands, the cash floor and the volatility cap. Pure: the same inputs always give the same
 * mandate.
 */
export function buildMandate(p: ProfileState, assets: readonly Asset[], ctx: MandateContext): Mandate {
  const idx = Math.min(5, Math.max(1, p.riskScore)) - 1;
  const eligible: Record<string, boolean> = {};
  const ineligibleReason: Record<string, string> = {};
  const maxAssetWeightBps: Record<string, Bps> = {};
  for (const a of assets) {
    const why = unsuitabilityReason(a, p);
    eligible[a.id] = why === null;
    if (why) ineligibleReason[a.id] = why;
    maxAssetWeightBps[a.id] = why === null ? assetWeightCap(a) : 0;
  }

  let equityMax = EQUITY_MAX[idx]!;
  if (p.age >= 75) equityMax = Math.max(0, equityMax - 1500);
  else if (p.age >= 65) equityMax = Math.max(0, equityMax - 1000);
  if (p.horizonYears < 3) equityMax = Math.min(equityMax, 2000);
  const groupBands = {} as Record<Group, GroupBand>;
  for (const g of GROUPS) groupBands[g] = { minBps: 0, maxBps: 10_000 };
  groupBands.EQUITY.maxBps = equityMax;
  groupBands.REAL_ASSETS.maxBps = REAL_MAX[idx]!;
  groupBands.ALTERNATIVES.maxBps = p.riskScore >= 5 && p.sophisticated ? 1000 : 0;

  const minCashBps = minCashBpsFor(ctx.liquidityNeed);
  let volCap = VOL_CAP[idx]!;
  if (ctx.deRisk) volCap *= 0.6;

  const m: Mandate = {
    clientId: p.clientId,
    version: ctx.version,
    effectiveDay: ctx.day,
    riskScore: p.riskScore,
    maxAssetRisk: maxAssetRiskFor(p),
    eligible,
    ineligibleReason,
    maxAssetWeightBps,
    groupBands,
    minCashBps,
    volCap,
    riskAversion: RISK_AVERSION[idx]!,
    buyFrozen: !p.kycValid,
  };
  if (!p.kycValid) m.buyFrozenReason = "KYC expired: buys frozen until renewal";
  return m;
}

/** The allocation group an asset counts toward. */
export function groupOf(asset: Asset): Group {
  return CLASS_GROUP[asset.assetClass];
}

/** Total value per allocation group, given each asset's value. */
export function groupValues(assets: readonly Asset[], valueOf: (assetId: string, index: number) => Cents): Record<Group, Cents> {
  const totals = Object.fromEntries(GROUPS.map((g) => [g, 0])) as Record<Group, Cents>;
  assets.forEach((a, i) => (totals[groupOf(a)] += valueOf(a.id, i)));
  return totals;
}
