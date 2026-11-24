/*
 * Seeded randomness for the benchmark. Only 32-bit integer arithmetic (Math.imul, >>> 0, xor,
 * shifts) is used, so every JavaScript engine on every platform produces the same sequence.
 *
 * - Generator: mulberry32 (Tommy Ettinger, public domain). 32-bit state, period 2^32; plenty
 *   for map generation (a 100×100 map draws < 10^4 numbers) and not used for anything
 *   security-related.
 * - Seed derivation: each part goes through the murmur3 32-bit finalizer (fmix32) and is folded
 *   into the running hash with a boost::hash_combine-style step, then the result is finalized
 *   again. Order matters, so (size, densityIndex, mapIndex) tuples get independent seeds.
 */

const UINT32_RANGE = 0x1_0000_0000
const MULBERRY_INCREMENT = 0x6d2b79f5
/** 2^32 / φ, the usual hash_combine constant. */
const GOLDEN_RATIO_32 = 0x9e3779b9

/** Returns the next uint32 in [0, 2^32). */
export type Rng = () => number

function assertUint32(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0 || value >= UINT32_RANGE) {
    throw new RangeError(`${name} must be an integer in [0, 2^32), got ${value}`)
  }
}

/** mulberry32 seeded with a uint32. Each call returns a uint32. */
export function createRng(seed: number): Rng {
  assertUint32(seed, 'seed')
  let state = seed
  return () => {
    state = (state + MULBERRY_INCREMENT) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return (t ^ (t >>> 14)) >>> 0
  }
}

/** murmur3 fmix32: a bijection on uint32 with full avalanche. */
function fmix32(value: number): number {
  let h = value >>> 0
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/** Deterministic uint32 seed for a sub-stream, e.g. deriveSeed(baseSeed, gridSize, densityIndex, mapIndex). */
export function deriveSeed(base: number, ...parts: number[]): number {
  assertUint32(base, 'base seed')
  let h = fmix32(base ^ GOLDEN_RATIO_32)
  parts.forEach((part, i) => {
    assertUint32(part, `seed part ${i}`)
    h = (h ^ (fmix32(part) + GOLDEN_RATIO_32 + (h << 6) + (h >>> 2))) >>> 0
  })
  // Fold in the part count so deriveSeed(b) and deriveSeed(b, 0) differ.
  return fmix32(h ^ Math.imul(parts.length, GOLDEN_RATIO_32))
}

/**
 * Uniform integer in [0, n) by rejection sampling: draws that fall in the incomplete last block
 * of 2^32 are rejected, so there is no modulo bias.
 */
export function randomInt(rng: Rng, n: number): number {
  if (!Number.isInteger(n) || n < 1 || n > UINT32_RANGE) throw new RangeError(`n must be an integer in [1, 2^32], got ${n}`)
  const limit = UINT32_RANGE - (UINT32_RANGE % n)
  for (;;) {
    const value = rng()
    if (value < limit) return value % n
  }
}
