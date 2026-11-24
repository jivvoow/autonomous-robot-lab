/*
 * Descriptive statistics for timing summaries. All functions throw on an empty input or a
 * non-finite value rather than returning NaN, so a bad measurement can't slip into a dataset.
 *
 * Quantiles use linear interpolation between order statistics (Hyndman & Fan type 7, the
 * default of R `quantile`, NumPy `percentile` and pandas): for sorted x of length n,
 * h = (n − 1)·p, q = x[⌊h⌋] + (h − ⌊h⌋)·(x[⌊h⌋ + 1] − x[⌊h⌋]).
 */

function checked(values: readonly number[]): readonly number[] {
  if (values.length === 0) throw new RangeError('statistics of an empty list are undefined')
  for (const value of values) {
    if (!Number.isFinite(value)) throw new RangeError(`non-finite value in statistics input: ${value}`)
  }
  return values
}

export function mean(values: readonly number[]): number {
  let sum = 0
  for (const value of checked(values)) sum += value
  return sum / values.length
}

export function min(values: readonly number[]): number {
  let result = Infinity
  for (const value of checked(values)) if (value < result) result = value
  return result
}

/** Type-7 quantile, p in [0, 1]. */
export function quantile(values: readonly number[], p: number): number {
  if (!(p >= 0 && p <= 1)) throw new RangeError(`quantile p must be in [0, 1], got ${p}`)
  const sorted = [...checked(values)].sort((a, b) => a - b)
  const h = (sorted.length - 1) * p
  const lo = Math.floor(h)
  const hi = Math.min(lo + 1, sorted.length - 1)
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo])
}

export function median(values: readonly number[]): number {
  return quantile(values, 0.5)
}
