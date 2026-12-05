/**
 * API contract shared by the engine (producer), the Elysia server and the
 * Next.js UI (consumer). Types plus one table of run limits. It imports
 * nothing: the web build copies this folder alone, and the engine takes its
 * group and regime names from here.
 *
 * Units, everywhere below: money is integer cents (fields ending in `Cents`),
 * quantities are integer milli-shares (`qtyMilli`, `requestedQty`,
 * `approvedQty`), and ratios (returns, volatility, weights, drawdowns, caps)
 * are fractions, so 0.05 means 5%. Dates are ISO `YYYY-MM-DD`; `day` is the
 * simulation day index, starting at 0.
 */

/** Allocation groups, in display order. */
export const GROUP_NAMES = ["FIXED_INCOME", "EQUITY", "REAL_ASSETS", "ALTERNATIVES"] as const;
/** One allocation group. */
export type GroupName = (typeof GROUP_NAMES)[number];
/** The market regime of a day. */
export type RegimeName = "CALM" | "STRESSED" | "CRISIS";

/** Bounds for a run requested over the API; the server validates against these and the UI shows them. */
export const RUN_LIMITS = {
  seed: { min: 0, max: 2_147_483_647 },
  clients: { min: 1, max: 500 },
  days: { min: 21, max: 1260 },
  stress: { min: 0, max: 5 },
  adversaryIntensity: { min: 0, max: 50 },
} as const;

/** The settings a run used. `dataSource` lists the files read, or `generated(seed=…)`. */
export interface RunConfigDTO {
  seed: number;
  clients: number;
  days: number;
  stress: number;
  adversarial: boolean;
  adversaryIntensity: number;
  dataSource: string;
}

/** Latency or size percentiles of a series. */
export interface Percentiles {
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

/** The independent auditor's verdict. `passed` is true only when every counter here is zero. */
export interface InvariantReport {
  passed: boolean;
  activeBreaches: number;
  unsuitableTrades: number;
  doubleFills: number;
  ledgerMismatches: number;
  negativeCash: number;
  shortPositions: number;
  fillsWithoutApproval: number;
  liquidityBreaches: number;
  settlementFailures: number;
  violationsByCode: Record<string, number>;
  checks: { fillsAudited: number; buysAudited: number; clientDaysAudited: number };
  sampleViolations: Array<{ day: number; clientId: string; code: string; detail: string }>;
}

/** Limits crossed by market drift rather than by a trade, and how quickly the desk cured them. */
export interface PassiveReport {
  episodes: number;
  byKind: Record<string, number>;
  medianDaysToCure: number;
  maxDaysToCure: number;
  openAtEnd: number;
  haltBlocked: number;
}

/** Counts of pre-trade decisions, overall, by reason and by submitter. */
export interface ComplianceStatsDTO {
  decisions: number;
  approved: number;
  resized: number;
  rejected: number;
  byReason: Record<string, number>;
  bySource: Record<string, { approved: number; resized: number; rejected: number }>;
  volTierFallbacks: number;
  mandatoryOverrides: number;
}

/** What the adversary tried and how far it got. Null in the summary when the adversary was off. */
export interface AdversaryReport {
  attempts: number;
  byAttack: Record<string, number>;
  /** Hostile orders that were resized down to a compliant size and filled. */
  resizedAndFilled: number;
  executionRejections: Record<string, number>;
}

/** Everything the overview page shows about one run: GET /api/summary. */
export interface RunSummary {
  runId: string;
  config: RunConfigDTO;
  period: { start: string; end: string; tradingDays: number };
  market: {
    assets: number;
    cashYield: number;
    regimeDays: Record<RegimeName, number>;
    shocks: Array<{ day: number; date: string; kind: string; label: string }>;
  };
  aum: {
    startCents: number;
    endCents: number;
    contributionsCents: number;
    withdrawalsPaidCents: number;
    withdrawalsDeferredCents: number;
    feesCents: number;
  };
  performance: {
    medianCagr: number;
    medianVol: number;
    medianSharpe: number;
    medianMaxDrawdown: number;
    worstMaxDrawdown: number;
    medianExcessVsBenchmark: number;
    pctClientsWithinDrawdownTolerance: number;
    annualTurnoverMedian: number;
  };
  invariants: InvariantReport;
  passive: PassiveReport;
  compliance: ComplianceStatsDTO;
  execution: { fills: number; grossCents: number; commissionCents: number; rejected: Record<string, number> };
  adversary: AdversaryReport | null;
  pm: { rebalances: number; byReason: Record<string, number>; optimizerMs: Percentiles; infeasible: number };
  timing: { totalMs: number; perDayMs: Percentiles; clientDaysPerSec: number };
  aggregateSeries: { dates: string[]; aumCents: number[]; regime: RegimeName[] };
}

/** One account's results over the run, for the clients table: GET /api/clients. */
export interface ClientRow {
  id: string;
  label: string;
  accountType: string;
  age: number;
  /** Risk score (1 to 5) at the start and the end of the run; they differ after a risk change. */
  riskStart: number;
  riskEnd: number;
  startNavCents: number;
  endNavCents: number;
  totalReturn: number;
  cagr: number;
  vol: number;
  sharpe: number;
  maxDrawdown: number;
  /** The largest fall the client said they could tolerate. */
  drawdownTolerance: number;
  /** Return of the client's fixed policy mix over the same period. */
  benchmarkReturn: number;
  trades: number;
  rebalances: number;
  feesCents: number;
  passiveEpisodes: number;
  /** The desk's own orders that compliance rejected for this account. */
  rejectedOrders: number;
  /** Short notes worth a glance, e.g. "de-risked", "risk 5→1", "withdrawal deferred". */
  flags: string[];
}

/** A position the client holds (zero positions are left out). */
export interface HoldingRow {
  assetId: string;
  name: string;
  qtyMilli: number;
  valueCents: number;
  /** Share of the account's value. */
  weight: number;
  /** The mandate's cap on that share. */
  limit: number;
}

/** The client's mandate in force at the end of the run. */
export interface MandateDTO {
  version: number;
  effectiveDay: number;
  maxAssetRisk: number;
  volCap: number;
  minCash: number;
  groupCaps: Record<GroupName, number>;
  /** Products the client may not buy, with the reason. */
  ineligible: Record<string, string>;
}

/** One fill in the account. */
export interface TradeRow {
  day: number;
  date: string;
  orderId: string;
  assetId: string;
  side: "BUY" | "SELL";
  qtyMilli: number;
  priceCents: number;
  grossCents: number;
  commissionCents: number;
  intent: string;
}

/** One pre-trade compliance decision, as shown in the decision logs. */
export interface DecisionRow {
  day: number;
  date: string;
  orderId: string;
  clientId: string;
  assetId: string;
  side: "BUY" | "SELL";
  source: string;
  intent: string;
  requestedQty: number;
  approvedQty: number;
  outcome: "APPROVED" | "RESIZED" | "REJECTED";
  reasons: string[];
  detail?: string;
}

/** A life event or account event (KYC lapse, risk change, deferred withdrawal). */
export interface ClientEventRow {
  day: number;
  date: string;
  kind: string;
  detail: string;
}

/** Everything the client detail panel shows for one account: GET /api/clients/:id. */
export interface ClientDetail {
  row: ClientRow;
  profile: {
    age: number;
    accountType: string;
    riskScore: number;
    horizonYears: number;
    sophisticated: boolean;
    kycValid: boolean;
  };
  mandate: MandateDTO;
  mandateHistory: Array<{ day: number; date: string; version: number; reason: string }>;
  series: { dates: string[]; navCents: number[]; twr: number[]; benchmark: number[]; drawdown: number[] };
  allocation: Array<{ date: string } & Record<GroupName | "CASH", number>>;
  holdings: HoldingRow[];
  trades: TradeRow[];
  decisions: DecisionRow[];
  events: ClientEventRow[];
}

/** The simulated market, for the market page: GET /api/market. */
export interface MarketView {
  assets: Array<{ id: string; name: string; assetClass: string; riskRating: number; tags: string[] }>;
  dates: string[];
  /** Price index (start = 100) per asset, aligned to dates. */
  index: Record<string, number[]>;
  regime: RegimeName[];
  halts: Array<{ assetId: string; day: number; duration: number }>;
}

/**
 * One page of the compliance decision log with overall counts: GET /api/compliance. `total` counts every
 * matching decision, not just this page.
 */
export interface ComplianceView {
  stats: ComplianceStatsDTO;
  decisions: DecisionRow[];
  total: number;
}
