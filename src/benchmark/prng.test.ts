import { describe, expect, it } from 'vitest'
import { createRng, deriveSeed, randomInt } from './prng'

const draw = (seed: number, n: number) => {
  const rng = createRng(seed)
  return Array.from({ length: n }, () => rng())
}

describe('createRng (mulberry32)', () => {
  it('matches the reference mulberry32 sequence', () => {
    // Produced by the canonical published JS snippet (float output × 2^32).
    expect(draw(0, 4)).toEqual([1144304738, 1416247, 958946056, 627933444])
    expect(draw(1, 4)).toEqual([2693262067, 11749833, 2265367787, 4213581821])
    expect(draw(20261124, 4)).toEqual([789656694, 4142447772, 2721962107, 3925419228])
  })

  it('is deterministic and returns uint32 values', () => {
    const a = draw(42, 1000)
    expect(draw(42, 1000)).toEqual(a)
    for (const value of a) {
      expect(Number.isInteger(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(2 ** 32)
    }
    expect(draw(43, 1000)).not.toEqual(a)
  })

  it('rejects seeds that are not uint32', () => {
    for (const seed of [-1, 1.5, 2 ** 32, Number.NaN]) expect(() => createRng(seed)).toThrow(RangeError)
  })
})

describe('deriveSeed', () => {
  it('is deterministic and order-sensitive', () => {
    expect(deriveSeed(7, 20, 1, 3)).toBe(deriveSeed(7, 20, 1, 3))
    expect(deriveSeed(7, 20, 1, 3)).not.toBe(deriveSeed(7, 20, 3, 1))
    expect(deriveSeed(7)).not.toBe(deriveSeed(7, 0))
    expect(deriveSeed(7, 0)).not.toBe(deriveSeed(7, 0, 0))
  })

  it('gives distinct seeds across a full benchmark design and across base seeds', () => {
    const seeds = new Set<number>()
    let count = 0
    for (const base of [0, 1, 20261124]) {
      for (const size of [20, 50, 100]) {
        for (let d = 0; d < 5; d++) {
          for (let m = 0; m < 40; m++) {
            const seed = deriveSeed(base, size, d, m)
            expect(seed).toBeGreaterThanOrEqual(0)
            expect(seed).toBeLessThan(2 ** 32)
            seeds.add(seed)
            count++
          }
        }
      }
    }
    expect(seeds.size).toBe(count)
  })

  it('rejects parts that are not uint32', () => {
    expect(() => deriveSeed(1, -1)).toThrow(RangeError)
    expect(() => deriveSeed(1.5)).toThrow(RangeError)
  })
})

describe('randomInt', () => {
  it('stays in [0, n) and covers every value', () => {
    const rng = createRng(5)
    const seen = new Set<number>()
    for (let i = 0; i < 2000; i++) {
      const value = randomInt(rng, 7)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(7)
      seen.add(value)
    }
    expect(seen.size).toBe(7)
    expect(randomInt(rng, 1)).toBe(0)
  })

  it('rejects draws in the incomplete last block (no modulo bias)', () => {
    // n = 3·2^30: limit = 2^32 − 2^30, so the first draw is rejected and the second used.
    const values = [2 ** 32 - 1, 5]
    const rng = () => values.shift() as number
    expect(randomInt(rng, 3 * 2 ** 30)).toBe(5)
  })

  it('rejects invalid n', () => {
    const rng = createRng(1)
    for (const n of [0, -1, 2.5, 2 ** 32 + 1]) expect(() => randomInt(rng, n)).toThrow(RangeError)
  })
})
