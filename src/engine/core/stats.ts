/** Trading days in a year, used to annualise daily figures. */
export const TRADING_DAYS_PER_YEAR = 252;

/** Arithmetic mean; 0 for an empty series. */
export function mean(xs: ArrayLike<number>): number {
  if (xs.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += xs[i]!;
  return s / xs.length;
}

/** Sample standard deviation (n − 1 denominator); 0 for fewer than two values. */
export function stdev(xs: ArrayLike<number>): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += (xs[i]! - m) ** 2;
  return Math.sqrt(s / (xs.length - 1));
}

/** Nearest-rank percentile, p in [0, 100]. */
export function percentile(xs: readonly number[], p: number): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank]!;
}

/** Drawdown from the running peak at each point, as a positive fraction. */
export function drawdownSeries(values: ArrayLike<number>): number[] {
  const out = new Array<number>(values.length);
  let peak = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v > peak) peak = v;
    out[i] = peak > 0 ? (peak - v) / peak : 0;
  }
  return out;
}

/** Largest drawdown of a value series, as a positive fraction. */
export function maxDrawdown(values: ArrayLike<number>): number {
  return drawdownSeries(values).reduce((worst, d) => Math.max(worst, d), 0);
}

/** Round to `digits` decimal places, for reports and JSON output. */
export function round(x: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
