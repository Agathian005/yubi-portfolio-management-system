import { adjustPrice, feeBps, notional, type Cents, type MilliShares, type PriceCents } from "../core/money";
import type { Side } from "../domain/types";

/** Broker commission in basis points of gross notional (always rounded up). */
export const COMMISSION_BPS = 1;
/** Max share of an asset's ADV a single order may take. */
export const ORDER_PARTICIPATION_CAP = 0.05;
/** Max share of an asset's ADV the whole firm may trade in a day (both sides). */
export const FIRM_PARTICIPATION_CAP = 0.1;

/** What an order would cost if executed now: price after spread and impact, gross notional and commission. */
export interface ExecutionQuote {
  execPriceCents: PriceCents;
  grossCents: Cents;
  commissionCents: Cents;
  /** Cash impact: negative for buys, positive for sells. */
  cashDeltaCents: Cents;
  impactBps: number;
}

/**
 * Square-root market-impact model: impact = 75bps * sqrt(qty / ADV), plus half
 * spread. Monotone non-decreasing in qty, which compliance relies on when it
 * binary-searches the largest compliant order size.
 */
export function impactBps(qty: MilliShares, advShares: MilliShares): number {
  if (advShares <= 0) return 10_000;
  return Math.ceil(75 * Math.sqrt(qty / advShares));
}

/**
 * Price an order of `qty` milli-shares at today's mid. Rounding always goes against the client, so a quote is
 * never cheaper than the fill.
 */
export function quote(side: Side, qty: MilliShares, mid: PriceCents, halfSpreadBps: number, advShares: MilliShares): ExecutionQuote {
  const imp = impactBps(qty, advShares);
  const execPriceCents = adjustPrice(mid, Math.min(9_999, halfSpreadBps + imp), side);
  const grossCents = notional(qty, execPriceCents, side === "BUY" ? "ceil" : "floor");
  const commissionCents = feeBps(grossCents, COMMISSION_BPS);
  const cashDeltaCents = side === "BUY" ? -(grossCents + commissionCents) : grossCents - commissionCents;
  return { execPriceCents, grossCents, commissionCents, cashDeltaCents, impactBps: imp };
}
