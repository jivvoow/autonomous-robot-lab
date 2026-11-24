import { describe, expect, it } from 'vitest'
import { mean, median, min, quantile } from './stats'

describe('stats', () => {
  it('median of odd and even lengths, unsorted input', () => {
    expect(median([5, 1, 3])).toBe(3)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(median([7])).toBe(7)
  })

  it('mean and min', () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5)
    expect(mean([0.5])).toBe(0.5)
    expect(min([3, -1, 2])).toBe(-1)
  })

  it('type-7 quantiles match hand-computed values', () => {
    const x = [10, 20, 30, 40, 50]
    // h = 4p
    expect(quantile(x, 0)).toBe(10)
    expect(quantile(x, 1)).toBe(50)
    expect(quantile(x, 0.25)).toBe(20)
    expect(quantile(x, 0.9)).toBeCloseTo(46, 12) // h = 3.6 → 40 + 0.6·10
    // n = 10, p = 0.9 → h = 8.1 → x[8] + 0.1·(x[9] − x[8]) = 9 + 0.1 = 9.1
    expect(quantile([10, 9, 8, 7, 6, 5, 4, 3, 2, 1], 0.9)).toBeCloseTo(9.1, 12)
    expect(quantile([3], 0.9)).toBe(3)
  })

  it('does not mutate its input', () => {
    const x = [3, 1, 2]
    median(x)
    expect(x).toEqual([3, 1, 2])
  })

  it('throws on empty input, non-finite values and invalid p', () => {
    expect(() => median([])).toThrow(RangeError)
    expect(() => mean([])).toThrow(RangeError)
    expect(() => min([])).toThrow(RangeError)
    expect(() => mean([1, Number.NaN])).toThrow(RangeError)
    expect(() => quantile([1, Infinity], 0.5)).toThrow(RangeError)
    expect(() => quantile([1], 1.5)).toThrow(RangeError)
    expect(() => quantile([1], Number.NaN)).toThrow(RangeError)
  })
})
