import { GROUP_NAMES, type GroupName, type RegimeName } from "../../contracts/api";
import type { Bps, Cents, MilliShares, PriceCents } from "../core/money";

// Universe

/** Every asset class a product can belong to. */
export const ASSET_CLASSES = [
  "GOV_BOND",
  "CORP_BOND",
  "HY_BOND",
  "EQUITY_DEV",
  "EQUITY_EM",
  "REAL_ESTATE",
  "COMMODITY",
  "ALTERNATIVE",
] as const;
/** One of ASSET_CLASSES. */
export type AssetClass = (typeof ASSET_CLASSES)[number];

/** Allocation groups partition the asset classes; mandates set bands per group. */
export const GROUPS = GROUP_NAMES;
/** One allocation group: FIXED_INCOME, EQUITY, REAL_ASSETS or ALTERNATIVES. */
export type Group = GroupName;

/** The allocation group each asset class counts toward in a mandate's group bands. */
export const CLASS_GROUP: Record<AssetClass, Group> = {
  GOV_BOND: "FIXED_INCOME",
  CORP_BOND: "FIXED_INCOME",
  HY_BOND: "FIXED_INCOME",
  EQUITY_DEV: "EQUITY",
  EQUITY_EM: "EQUITY",
  REAL_ESTATE: "EQUITY",
  COMMODITY: "REAL_ASSETS",
  ALTERNATIVE: "ALTERNATIVES",
};

/** Market factors driving correlated returns. */
export const FACTORS = ["EQUITY", "RATES", "CREDIT", "COMMODITY", "EM", "CRYPTO"] as const;
/** One of FACTORS. */
export type Factor = (typeof FACTORS)[number];

/** A product the desk can trade, with the terms the market generator and the suitability rules need. */
export interface Asset {
  id: string;
  name: string;
  assetClass: AssetClass;
  /** 1 (lowest) .. 5 (highest) product risk rating. */
  riskRating: number;
  /** Product tags used by suitability/ESG rules: complex, leveraged, crypto, fossil, illiquid, ... */
  tags: string[];
  initialPrice: number;
  /** Average daily traded value in dollars. */
  advDollars: number;
  halfSpreadBps: Bps;
  /** Annualised drift and idiosyncratic vol. */
  drift: number;
  idioVol: number;
  /** Factor loadings (missing = 0). */
  loadings: Partial<Record<Factor, number>>;
  /** Daily-reset leveraged product on another asset. */
  leverage?: { underlying: string; multiple: number; annualFee: number };
}

/** Everything tradable in a run, plus the factor model the market generator draws returns from. */
export interface Universe {
  assets: Asset[];
  /** Annualised money-market yield paid on cash balances. */
  cashYield: number;
  /** Annualised factor vols in the calm regime. */
  factorVols: Record<Factor, number>;
  /** Factor correlation matrix in calm regime (row-major, FACTORS order). */
  factorCorr: number[][];
}

// Clients

/** The account's tax wrapper. Retirement accounts may not hold leveraged products. */
export type AccountType = "TAXABLE" | "RETIREMENT" | "TRUST";

/** Whether a scheduled cash flow pays money into the account or out of it. */
export type CashFlowKind = "CONTRIBUTION" | "WITHDRAWAL";

/** A scheduled deposit or withdrawal on a given simulation day. */
export interface CashFlow {
  day: number;
  amountCents: Cents; // always > 0; kind gives direction
  kind: CashFlowKind;
}

/** A change to the client's circumstances on a given day. Each one makes suitability rebuild the mandate. */
export type LifeEvent =
  | { day: number; type: "RISK_CHANGE"; riskScore: number; reason: string }
  | { day: number; type: "KYC_EXPIRED" }
  | { day: number; type: "KYC_RENEWED" }
  | { day: number; type: "ADD_EXCLUSION"; tag: string }
  | { day: number; type: "HORIZON_CHANGE"; horizonYears: number };

/** A client as onboarded: profile, starting cash, scheduled cash flows and future life events. */
export interface Client {
  id: string;
  label: string;
  age: number;
  accountType: AccountType;
  /** 1 = capital preservation ... 5 = aggressive growth. */
  riskScore: number;
  horizonYears: number;
  sophisticated: boolean;
  initialCashCents: Cents;
  /** Max tolerable peak-to-trough loss; drives the drawdown de-risk overlay. */
  drawdownTolerance: number;
  exclusions: { tags: string[]; assetIds: string[] };
  cashflows: CashFlow[];
  events: LifeEvent[];
}

// Mandate (IPS)

/** Minimum and maximum share of the account, in bps, allowed in one allocation group. */
export interface GroupBand {
  minBps: Bps;
  maxBps: Bps;
}

/** Investment Policy Statement derived from a client's current profile. */
export interface Mandate {
  clientId: string;
  /** Increases each time suitability rebuilds the mandate. */
  version: number;
  /** Simulation day this version took effect. */
  effectiveDay: number;
  riskScore: number;
  /** Highest product risk rating the client may buy. */
  maxAssetRisk: number;
  /** Per asset id: may the client buy it? */
  eligible: Record<string, boolean>;
  /** Per ineligible asset id: the suitability rule that excludes it. */
  ineligibleReason: Record<string, string>;
  /** Per asset id: the most of the account it may be, in bps (0 when ineligible). */
  maxAssetWeightBps: Record<string, Bps>;
  groupBands: Record<Group, GroupBand>;
  /** Cash the account must keep for upcoming withdrawals, in bps of its value. */
  minCashBps: Bps;
  /** Annualised ex-ante volatility ceiling. */
  volCap: number;
  /** Risk-aversion used by the optimiser. */
  riskAversion: number;
  /** True while KYC is expired: sells are allowed, buys are not. */
  buyFrozen: boolean;
  buyFrozenReason?: string;
}

// Market

/** Market regime of a day: CALM, STRESSED or CRISIS. */
export type Regime = RegimeName;

/** What the desk sees of the market on one day, in universe order. */
export interface MarketDay {
  date: string;
  priceCents: PriceCents[];
  halted: boolean[];
  /** Average daily volume, in milli-shares. */
  advShares: MilliShares[];
}

// Orders & fills

/** Buy or sell. Short selling is never allowed. */
export type Side = "BUY" | "SELL";

/**
 * Why an order was raised. ADVERSARIAL marks orders from the adversary agent, for reporting only; compliance
 * treats every source the same.
 */
export type OrderIntent =
  | "REBALANCE"
  | "CURE_BREACH"
  | "LIQUIDATE_UNSUITABLE"
  | "RAISE_CASH"
  | "ADVERSARIAL";

/**
 * One order for one asset in one account. `source` is filled in by compliance from the submitter's credential,
 * never trusted from the sender.
 */
export interface Order {
  orderId: string;
  clientId: string;
  assetId: string;
  side: Side;
  qty: MilliShares;
  day: number;
  intent: OrderIntent;
  source: string;
}

/**
 * The orders one submitter sends for one client on one day. Compliance reviews a batch as a whole, sells before
 * buys.
 */
export interface OrderBatch {
  batchId: string;
  clientId: string;
  day: number;
  source: string;
  orders: Order[];
  /** Submitter capability minted by Compliance; unforgeable (object identity). */
  credential?: object;
}

/** Why compliance cut an order's size or rejected it. */
export type RejectReason =
  | "MALFORMED"
  | "UNKNOWN_CLIENT"
  | "UNKNOWN_ASSET"
  | "STALE_ORDER"
  | "DUPLICATE_ORDER"
  | "UNSUITABLE_ASSET"
  | "KYC_FROZEN"
  | "HALTED"
  | "SHORT_SELL"
  | "INSUFFICIENT_CASH"
  | "CONCENTRATION"
  | "GROUP_LIMIT"
  | "LIQUIDITY"
  | "VOL_CAP"
  | "SELF_CROSS"
  | "BELOW_MIN_SIZE"
  | "UNAUTHORIZED"
  | "COST_BUDGET";

/** Compliance's ruling on one order: the size it approved (possibly less than requested, or zero) and why. */
export interface ComplianceDecision {
  orderId: string;
  batchId: string;
  clientId: string;
  assetId: string;
  side: Side;
  day: number;
  source: string;
  intent: OrderIntent;
  requestedQty: MilliShares;
  approvedQty: MilliShares;
  outcome: "APPROVED" | "RESIZED" | "REJECTED";
  reasons: RejectReason[];
  detail?: string;
}

/** Capability object minted only by the Compliance agent. */
export interface Approval {
  readonly order: Readonly<Order>;
  readonly approvedQty: MilliShares;
}

/** An executed order. Prices are cents per share, amounts are cents, and the client always pays the rounding. */
export interface Fill {
  fillId: string;
  orderId: string;
  clientId: string;
  assetId: string;
  side: Side;
  qty: MilliShares;
  execPriceCents: PriceCents;
  grossCents: Cents;
  commissionCents: Cents;
  day: number;
  intent: OrderIntent;
}

// Ledger

/** The kinds of entry an account's journal records. */
export type JournalKind =
  | "DEPOSIT"
  | "CONTRIBUTION"
  | "WITHDRAWAL"
  | "BUY"
  | "SELL"
  | "COMMISSION"
  | "INTEREST";

/**
 * One journal line. Replaying the journal from the start must reproduce the account's cash and positions exactly
 * (the auditor checks this).
 */
export interface JournalEntry {
  /** Strictly increasing within an account. */
  seq: number;
  day: number;
  kind: JournalKind;
  cashDelta: Cents;
  assetId?: string;
  qtyDelta?: MilliShares;
  /** The order id behind a trade or commission, or a reference for a cash flow. */
  ref?: string;
}
