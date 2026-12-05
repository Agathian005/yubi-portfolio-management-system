/**
 * Exact financial arithmetic.
 *
 * Ledger units (never floats):
 *   Cents       integer number of cents
 *   MilliShares integer number of 1/1000 shares (fractional-share brokerage)
 *   PriceCents  integer cents per whole share
 *
 * Any product that could exceed 2^53 is computed in BigInt and converted back
 * with an explicit rounding direction. Rounding always goes against the client
 * (outflows round up, inflows round down), so rounding can never create money.
 */

/** Integer cents. Every cash amount in the ledger uses this unit. */
export type Cents = number;
/** Integer thousandths of a share, so fractional shares stay exact. */
export type MilliShares = number;
/** Integer cents per whole share. */
export type PriceCents = number;
/** Basis points: 1 bps is 0.01%, so 10,000 bps is 100%. */
export type Bps = number;

/** Milli-shares in one share. */
export const MILLI_PER_SHARE = 1000;
const SHARE_SCALE = BigInt(MILLI_PER_SHARE);
const BPS_SCALE = 10_000n;

/** Thrown when an amount is not a safe integer or overflows; a programming error, never a business outcome. */
export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

/** Returns `x` unchanged if it is a safe integer; throws MoneyError otherwise. */
export function assertInt(x: number, label: string): number {
  if (!Number.isSafeInteger(x)) throw new MoneyError(`${label} must be a safe integer, got ${x}`);
  return x;
}

/** Returns `x` unchanged if it is a safe integer of zero or more; throws MoneyError otherwise. */
export function assertNonNegInt(x: number, label: string): number {
  assertInt(x, label);
  if (x < 0) throw new MoneyError(`${label} must be >= 0, got ${x}`);
  return x;
}

function toSafe(b: bigint, label: string): number {
  if (b > BigInt(Number.MAX_SAFE_INTEGER) || b < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new MoneyError(`${label} overflowed safe integer range: ${b}`);
  }
  return Number(b);
}

/** floor(a / b) for bigint with b > 0 (BigInt division truncates toward zero). */
function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && (a < 0n) !== (b < 0n) ? q - 1n : q;
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return -floorDiv(-a, b);
}

/** Value in cents of `qty` milli-shares at `price` cents/share. */
export function notional(qty: MilliShares, price: PriceCents, rounding: "floor" | "ceil"): Cents {
  assertInt(qty, "qty");
  assertInt(price, "price");
  const raw = BigInt(qty) * BigInt(price);
  const v = rounding === "floor" ? floorDiv(raw, SHARE_SCALE) : ceilDiv(raw, SHARE_SCALE);
  return toSafe(v, "notional");
}

/** ceil(amount * bps / 10_000) — fees are always rounded up (charged in full). */
export function feeBps(amount: Cents, bps: Bps): Cents {
  assertNonNegInt(amount, "amount");
  assertNonNegInt(bps, "bps");
  return toSafe(ceilDiv(BigInt(amount) * BigInt(bps), BPS_SCALE), "fee");
}

/** Price adjusted by +/- bps with rounding against the client. */
export function adjustPrice(price: PriceCents, bps: Bps, side: "BUY" | "SELL"): PriceCents {
  assertInt(price, "price");
  assertNonNegInt(bps, "bps");
  if (side === "BUY") return toSafe(ceilDiv(BigInt(price) * (BPS_SCALE + BigInt(bps)), BPS_SCALE), "price");
  const p = toSafe(floorDiv(BigInt(price) * (BPS_SCALE - BigInt(bps)), BPS_SCALE), "price");
  return Math.max(p, 0);
}

/** Largest qty (milli-shares) whose ceil-notional at `price` is <= budget. */
export function maxQtyForBudget(budget: Cents, price: PriceCents): MilliShares {
  assertInt(budget, "budget");
  assertInt(price, "price");
  if (budget <= 0 || price <= 0) return 0;
  // ceil(q*p/1000) <= B  <=>  q*p <= 1000*B
  return toSafe(floorDiv(BigInt(budget) * SHARE_SCALE, BigInt(price)), "qty");
}

/**
 * Exact ratio test: numerator / denominator <= limitBps / 10_000.
 * Used for every concentration/allocation limit so compliance never relies on floats.
 */
export function ratioWithinBps(numerator: Cents, denominator: Cents, limitBps: Bps): boolean {
  assertInt(numerator, "numerator");
  assertInt(denominator, "denominator");
  assertNonNegInt(limitBps, "limitBps");
  if (denominator <= 0) return numerator <= 0;
  return BigInt(numerator) * BPS_SCALE <= BigInt(limitBps) * BigInt(denominator);
}

/** Largest value v (cents) such that v / denominator <= limitBps/10_000. */
export function capFromBps(denominator: Cents, limitBps: Bps): Cents {
  assertInt(denominator, "denominator");
  if (denominator <= 0) return 0;
  return toSafe(floorDiv(BigInt(denominator) * BigInt(limitBps), BPS_SCALE), "cap");
}

/** Smallest value v (cents) such that v / denominator >= limitBps/10_000, e.g. a cash floor. */
export function ceilFromBps(denominator: Cents, limitBps: Bps): Cents {
  assertInt(denominator, "denominator");
  if (denominator <= 0) return 0;
  return toSafe(ceilDiv(BigInt(denominator) * BigInt(limitBps), BPS_SCALE), "floor");
}

/** Convert a float dollar price to integer cents (min 1 cent: a listed asset never trades at 0). */
export function dollarsToPriceCents(dollars: number): PriceCents {
  if (!Number.isFinite(dollars)) throw new MoneyError(`price must be finite, got ${dollars}`);
  return Math.max(1, Math.round(dollars * 100));
}

/** Convert a float dollar amount from input data to integer cents, rounding to the nearest cent. */
export function dollarsToCents(dollars: number): Cents {
  if (!Number.isFinite(dollars)) throw new MoneyError(`amount must be finite, got ${dollars}`);
  return Math.round(dollars * 100);
}

/** Weight (float) to basis points, floored so a float limit never loosens when converted. */
export function weightToBps(w: number): Bps {
  if (!Number.isFinite(w) || w < 0) throw new MoneyError(`weight must be finite and >= 0, got ${w}`);
  return Math.floor(w * 10_000 + 1e-9);
}

/** Format a fraction as a percentage string, e.g. 0.123 as "12.3%". */
export function fmtPct(fraction: number, digits = 1): string {
  return `${(fraction * 100).toFixed(digits)}%`;
}

/** Format cents as US dollars with thousands separators, e.g. 123456 as "$1,234.56". */
export function fmtCents(c: Cents): string {
  const sign = c < 0 ? "-" : "";
  const abs = Math.abs(c);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  return `${sign}$${whole}.${String(abs % 100).padStart(2, "0")}`;
}
