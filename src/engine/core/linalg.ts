/** Minimal dense linear algebra on row-major Float64Array matrices. */

/** A dense vector of n doubles. */
export type Vec = Float64Array;

/** A dense square n × n matrix stored row-major in one Float64Array. */
export interface Mat {
  readonly n: number;
  readonly data: Float64Array; // row-major n x n
}

/** An n × n matrix filled with `fill` (zero by default). */
export function mat(n: number, fill = 0): Mat {
  const data = new Float64Array(n * n);
  if (fill !== 0) data.fill(fill);
  return { n, data };
}

/** Element (i, j) of `m`. */
export function get(m: Mat, i: number, j: number): number {
  return m.data[i * m.n + j]!;
}

/** Write `v` to element (i, j) of `m`. */
export function set(m: Mat, i: number, j: number, v: number): void {
  m.data[i * m.n + j] = v;
}

/** The product m·x, written into `out` (reuse a buffer there to avoid allocating in hot loops). */
export function matVec(m: Mat, x: Vec, out: Vec = new Float64Array(m.n)): Vec {
  const { n, data } = m;
  for (let i = 0; i < n; i++) {
    let s = 0;
    const row = i * n;
    for (let j = 0; j < n; j++) s += data[row + j]! * x[j]!;
    out[i] = s;
  }
  return out;
}

/** The quadratic form xᵀ·m·x, skipping zero entries of x (portfolio weights are often sparse). */
export function quadForm(m: Mat, x: Vec): number {
  const { n, data } = m;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const xi = x[i]!;
    if (xi === 0) continue;
    let r = 0;
    const row = i * n;
    for (let j = 0; j < n; j++) r += data[row + j]! * x[j]!;
    s += xi * r;
  }
  return s;
}

/** The dot product of two vectors of equal length. */
export function dot(a: Vec, b: Vec): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/**
 * Cholesky factor L (lower) with escalating diagonal jitter for near-PSD inputs.
 * Returns L such that L L^T ≈ m.
 */
export function cholesky(m: Mat): Mat {
  const { n } = m;
  let trace = 0;
  for (let i = 0; i < n; i++) trace += Math.abs(get(m, i, i));
  // Jitter is bounded relative to the matrix scale: it may absorb floating-point
  // noise in a near-PSD matrix but must never "repair" a genuinely indefinite one.
  const maxJitter = Math.max(1e-300, (trace / Math.max(1, n)) * 1e-8);
  let jitter = 0;
  for (let attempt = 0; attempt < 8 && jitter <= maxJitter; attempt++) {
    const L = mat(n);
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      for (let j = 0; j <= i; j++) {
        let s = get(m, i, j) + (i === j ? jitter : 0);
        for (let k = 0; k < j; k++) s -= get(L, i, k) * get(L, j, k);
        if (i === j) {
          if (s <= 0 || !Number.isFinite(s)) {
            ok = false;
            break;
          }
          set(L, i, j, Math.sqrt(s));
        } else {
          set(L, i, j, s / get(L, j, j));
        }
      }
    }
    if (ok) return L;
    jitter = jitter === 0 ? maxJitter * 1e-6 : jitter * 10;
  }
  throw new Error("cholesky: matrix is not positive definite");
}

/** Largest eigenvalue upper bound via power iteration (symmetric PSD). */
export function maxEigen(m: Mat, iters = 60): number {
  const { n } = m;
  if (n === 0) return 0;
  let v = new Float64Array(n).fill(1 / Math.sqrt(n));
  let lambda = 0;
  const w = new Float64Array(n);
  for (let k = 0; k < iters; k++) {
    matVec(m, v, w);
    let norm = 0;
    for (let i = 0; i < n; i++) norm += w[i]! ** 2;
    norm = Math.sqrt(norm);
    if (norm === 0) return 0;
    lambda = norm;
    const next = new Float64Array(n);
    for (let i = 0; i < n; i++) next[i] = w[i]! / norm;
    v = next;
  }
  // Safety margin: power iteration converges from below.
  return lambda * 1.05;
}

/** Ex-ante volatility sqrt(wᵀΣw) of weights w under covariance cov. */
export function portfolioVol(cov: Mat, w: Vec): number {
  return Math.sqrt(Math.max(0, quadForm(cov, w)));
}
