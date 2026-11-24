import type { GridMap } from '../map/gridMap'
import type { SplitData, MapLayout } from './dataset'
import { isDiagonal, maskSize, transformMap } from './features'
import { ACTIONS, GOAL_FEATURES, SYMMETRIES, WINDOW_CELLS, type ActionId, type SplitName } from './schema'

/*
 * Post-generation leakage and balance report (docs/ML_DESIGN.md §4). Pure and deterministic.
 *
 * Hard failures (the CLI exits non-zero):
 * - a map_id in two splits, or in a split and benchmark v1,
 * - two layouts in different splits at Hamming distance 0, either directly or after one of the
 *   8 grid symmetries (training is augmented with all 8, so a rotated copy is a leak too).
 * Informational: near-duplicates (distance ≤ NEAR_DUPLICATE_DISTANCE), same-split duplicates,
 * exact (window, goal) overlap of evaluation samples with train, class balance.
 */

export const NEAR_DUPLICATE_DISTANCE = 2
/** Label used for the benchmark v1 map_id set in overlap results. */
export const BENCHMARK_V1_LABEL = 'bench-v1'
const MAX_EXAMPLES = 5
const FNV_OFFSET_BASIS = 0x811c9dc5
const FNV_PRIME = 0x01000193
/** Second hash stream: a different offset basis gives an independent-enough 32-bit hash. */
const FNV_OFFSET_BASIS_2 = 0x01000193 ^ 0x5bd1e995
const HASH_HIGH_BITS = 0x1fffff
const TWO_POW_32 = 2 ** 32

export interface MapIdOverlap {
  readonly a: SplitName
  /** Another split, or BENCHMARK_V1_LABEL. */
  readonly b: SplitName | typeof BENCHMARK_V1_LABEL
  readonly shared: number
  readonly examples: readonly string[]
}

export interface SplitDuplicates {
  readonly split: SplitName
  readonly maps: number
  readonly unique_map_ids: number
  /** Maps whose map_id already occurred earlier in the same split (same layout, other start/goal). */
  readonly duplicate_maps: number
}

export interface HammingResult {
  readonly a: SplitName
  /** Equal to `a` for the within-split comparison. */
  readonly b: SplitName
  readonly grid_size: number
  readonly pairs: number
  /** Minimum number of differing cells over all pairs; null without pairs. */
  readonly min_distance: number | null
  readonly pairs_within_near_duplicate: number
  /** Same, minimised over the 8 symmetries of the second layout. */
  readonly min_distance_any_symmetry: number | null
  readonly pairs_within_near_duplicate_any_symmetry: number
}

export interface SampleOverlap {
  readonly split: SplitName
  /** Identity (symmetry 0) samples of this split. */
  readonly samples: number
  /** Of those, samples whose exact window bytes and goal floats occur in train (any symmetry). */
  readonly in_train: number
  readonly share: number | null
}

export interface ClassBalance {
  readonly split: SplitName
  /** 'raw' = symmetry 0 rows only; 'augmented' = all rows (augmented splits only). */
  readonly scope: 'raw' | 'augmented'
  readonly samples: number
  /** expert_action counts keyed by action name, in ACTIONS order. */
  readonly action_counts: Readonly<Record<string, number>>
  readonly orthogonal_share: number | null
  readonly diagonal_share: number | null
  /** Mean number of optimal actions per sample. */
  readonly mean_optimal_actions: number | null
  /** Share of samples with more than one optimal action. */
  readonly multi_optimal_share: number | null
  readonly mean_valid_actions: number | null
  /** Share of samples where all 8 actions are valid. */
  readonly all_valid_share: number | null
}

export interface LeakageReport {
  readonly map_id_overlap: readonly MapIdOverlap[]
  readonly split_duplicates: readonly SplitDuplicates[]
  readonly hamming: readonly HammingResult[]
  readonly train_unique_observations: number | null
  readonly sample_overlap: readonly SampleOverlap[]
  readonly balance: readonly ClassBalance[]
  readonly hard_failures: readonly string[]
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator
}

// ---------------------------------------------------------------------------------------------
// map_id sets

export function mapIdOverlaps(splits: readonly SplitData[], v1MapIds: ReadonlySet<string>): MapIdOverlap[] {
  const ids = splits.map((s) => new Set(s.layouts.map((l) => l.map_id)))
  const result: MapIdOverlap[] = []
  const compare = (a: SplitName, b: MapIdOverlap['b'], left: Set<string>, right: ReadonlySet<string>) => {
    const shared = [...left].filter((id) => right.has(id)).sort()
    result.push({ a, b, shared: shared.length, examples: shared.slice(0, MAX_EXAMPLES) })
  }
  for (let i = 0; i < splits.length; i++) {
    for (let j = i + 1; j < splits.length; j++) compare(splits[i].split, splits[j].split, ids[i], ids[j])
  }
  splits.forEach((s, i) => compare(s.split, BENCHMARK_V1_LABEL, ids[i], v1MapIds))
  return result
}

export function splitDuplicates(split: SplitData): SplitDuplicates {
  const unique = new Set(split.layouts.map((l) => l.map_id)).size
  return { split: split.split, maps: split.layouts.length, unique_map_ids: unique, duplicate_maps: split.layouts.length - unique }
}

// ---------------------------------------------------------------------------------------------
// Layout Hamming distances on packed bitsets

export function packBits(cells: Uint8Array): Uint32Array {
  const words = new Uint32Array(Math.ceil(cells.length / 32))
  for (let i = 0; i < cells.length; i++) if (cells[i] !== 0) words[i >>> 5] |= 1 << (i & 31)
  return words
}

export function popcount32(value: number): number {
  let v = value - ((value >>> 1) & 0x55555555)
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333)
  return (Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) & 0xff
}

/** Hamming distance of two equal-length bitsets; stops early and returns a value > limit once it exceeds `limit`. */
export function hammingDistance(a: Uint32Array, b: Uint32Array, limit = Infinity): number {
  if (a.length !== b.length) throw new RangeError('bitsets differ in length')
  let distance = 0
  for (let i = 0; i < a.length; i++) {
    distance += popcount32((a[i] ^ b[i]) >>> 0)
    if (distance > limit) return distance
  }
  return distance
}

interface PackedLayout {
  readonly ones: number
  /** Index 0 = identity, then the other symmetries. */
  readonly variants: readonly Uint32Array[]
}

function packLayout(layout: MapLayout): PackedLayout {
  const base: GridMap = { spec: { cols: layout.grid_size, rows: layout.grid_size, cellSize: 1 }, cells: layout.cells }
  const variants = SYMMETRIES.map((_, s) => packBits(s === 0 ? layout.cells : transformMap(s, base).cells))
  let ones = 0
  for (const value of layout.cells) ones += value
  return { ones, variants }
}

interface Accumulator {
  pairs: number
  min: number
  near: number
}

function accumulate(acc: Accumulator, lowerBound: number, distance: (limit: number) => number): void {
  acc.pairs++
  // Popcount difference is a lower bound; skip pairs that cannot change the minimum or the near count.
  if (lowerBound > NEAR_DUPLICATE_DISTANCE && lowerBound >= acc.min) return
  const limit = Math.max(NEAR_DUPLICATE_DISTANCE, acc.min - 1)
  const d = distance(limit)
  if (d <= NEAR_DUPLICATE_DISTANCE) acc.near++
  if (d < acc.min) acc.min = d
}

function compareLayouts(a: SplitName, b: SplitName, gridSize: number, left: readonly PackedLayout[], right: readonly PackedLayout[], same: boolean): HammingResult {
  const direct: Accumulator = { pairs: 0, min: Infinity, near: 0 }
  const symmetric: Accumulator = { pairs: 0, min: Infinity, near: 0 }
  for (let i = 0; i < left.length; i++) {
    for (let j = same ? i + 1 : 0; j < right.length; j++) {
      const x = left[i]
      const y = right[j]
      const lowerBound = Math.abs(x.ones - y.ones)
      accumulate(direct, lowerBound, (limit) => hammingDistance(x.variants[0], y.variants[0], limit))
      accumulate(symmetric, lowerBound, (limit) => {
        let best = Infinity
        for (const variant of y.variants) best = Math.min(best, hammingDistance(x.variants[0], variant, Math.min(limit, best)))
        return best
      })
    }
  }
  const finite = (value: number) => (Number.isFinite(value) ? value : null)
  return {
    a,
    b,
    grid_size: gridSize,
    pairs: direct.pairs,
    min_distance: finite(direct.min),
    pairs_within_near_duplicate: direct.near,
    min_distance_any_symmetry: finite(symmetric.min),
    pairs_within_near_duplicate_any_symmetry: symmetric.near,
  }
}

/** Within-split and pairwise cross-split Hamming results for every grid size two splits share. */
export function layoutDistances(splits: readonly SplitData[]): HammingResult[] {
  const packed = splits.map((s) => {
    const bySize = new Map<number, PackedLayout[]>()
    for (const layout of s.layouts) {
      const list = bySize.get(layout.grid_size) ?? []
      list.push(packLayout(layout))
      bySize.set(layout.grid_size, list)
    }
    return bySize
  })
  const result: HammingResult[] = []
  for (let i = 0; i < splits.length; i++) {
    for (let j = i; j < splits.length; j++) {
      const sizes = [...packed[i].keys()].filter((size) => packed[j].has(size)).sort((x, y) => x - y)
      for (const size of sizes) {
        result.push(compareLayouts(splits[i].split, splits[j].split, size, packed[i].get(size) ?? [], packed[j].get(size) ?? [], i === j))
      }
    }
  }
  return result
}

// ---------------------------------------------------------------------------------------------
// Sample-level overlap (exact window bytes + goal float bits)

const SAMPLE_BYTES = WINDOW_CELLS + GOAL_FEATURES * 4

function sampleBytes(split: SplitData, index: number): Uint8Array {
  const bytes = new Uint8Array(SAMPLE_BYTES)
  bytes.set(split.windows.subarray(index * WINDOW_CELLS, (index + 1) * WINDOW_CELLS))
  const goals = split.goals.subarray(index * GOAL_FEATURES, (index + 1) * GOAL_FEATURES)
  bytes.set(new Uint8Array(goals.buffer, goals.byteOffset, goals.byteLength), WINDOW_CELLS)
  return bytes
}

/** 53-bit key from two FNV-1a streams; equality is always confirmed on the bytes. */
function hashKey(bytes: Uint8Array): number {
  let h1 = FNV_OFFSET_BASIS
  let h2 = FNV_OFFSET_BASIS_2
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], FNV_PRIME)
    h2 = Math.imul(h2 ^ bytes[i], FNV_PRIME) ^ (h2 >>> 15)
  }
  return (h2 & HASH_HIGH_BITS) * TWO_POW_32 + (h1 >>> 0)
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** Distinct (window, goal) contents of a split, all symmetries. */
export class ObservationSet {
  private readonly buckets = new Map<number, Uint8Array[]>()
  size = 0

  add(bytes: Uint8Array): void {
    const key = hashKey(bytes)
    const bucket = this.buckets.get(key)
    if (bucket === undefined) {
      this.buckets.set(key, [bytes])
    } else {
      if (bucket.some((existing) => bytesEqual(existing, bytes))) return
      bucket.push(bytes)
    }
    this.size++
  }

  has(bytes: Uint8Array): boolean {
    return this.buckets.get(hashKey(bytes))?.some((existing) => bytesEqual(existing, bytes)) ?? false
  }

  static fromSplit(split: SplitData): ObservationSet {
    const set = new ObservationSet()
    for (let i = 0; i < split.samples.length; i++) set.add(sampleBytes(split, i))
    return set
  }
}

export function sampleOverlap(split: SplitData, train: ObservationSet): SampleOverlap {
  let samples = 0
  let inTrain = 0
  split.samples.forEach((sample, i) => {
    if (sample.symmetry !== 0) return
    samples++
    if (train.has(sampleBytes(split, i))) inTrain++
  })
  return { split: split.split, samples, in_train: inTrain, share: ratio(inTrain, samples) }
}

// ---------------------------------------------------------------------------------------------
// Class balance

export function classBalance(split: SplitData, scope: ClassBalance['scope']): ClassBalance {
  const counts = new Array<number>(ACTIONS.length).fill(0)
  let samples = 0
  let diagonal = 0
  let optimalTotal = 0
  let multiOptimal = 0
  let validTotal = 0
  let allValid = 0
  for (const sample of split.samples) {
    if (scope === 'raw' && sample.symmetry !== 0) continue
    samples++
    counts[sample.expert_action]++
    if (isDiagonal(sample.expert_action as ActionId)) diagonal++
    const optimal = maskSize(sample.optimal_mask)
    optimalTotal += optimal
    if (optimal > 1) multiOptimal++
    const valid = maskSize(sample.valid_mask)
    validTotal += valid
    if (valid === ACTIONS.length) allValid++
  }
  return {
    split: split.split,
    scope,
    samples,
    action_counts: Object.fromEntries(ACTIONS.map((a, i) => [a.name, counts[i]])),
    orthogonal_share: ratio(samples - diagonal, samples),
    diagonal_share: ratio(diagonal, samples),
    mean_optimal_actions: ratio(optimalTotal, samples),
    multi_optimal_share: ratio(multiOptimal, samples),
    mean_valid_actions: ratio(validTotal, samples),
    all_valid_share: ratio(allValid, samples),
  }
}

// ---------------------------------------------------------------------------------------------

export function leakageReport(splits: readonly SplitData[], v1MapIds: ReadonlySet<string>): LeakageReport {
  const names = splits.map((s) => s.split)
  if (new Set(names).size !== names.length) throw new RangeError(`split names must be unique, got ${names.join(', ')}`)

  const hardFailures: string[] = []
  const overlaps = mapIdOverlaps(splits, v1MapIds)
  for (const o of overlaps) if (o.shared > 0) hardFailures.push(`map_id overlap ${o.a} ∩ ${o.b}: ${o.shared} (e.g. ${o.examples.join(', ')})`)

  const hamming = layoutDistances(splits)
  for (const h of hamming) {
    if (h.a === h.b) continue
    if (h.min_distance === 0) hardFailures.push(`identical layout in ${h.a} and ${h.b} (${h.grid_size}x${h.grid_size})`)
    else if (h.min_distance_any_symmetry === 0) hardFailures.push(`symmetric copy of a layout in ${h.a} and ${h.b} (${h.grid_size}x${h.grid_size})`)
  }

  const train = splits.find((s) => s.split === 'train')
  const trainSet = train === undefined ? null : ObservationSet.fromSplit(train)
  const sample_overlap = trainSet === null ? [] : splits.filter((s) => s.split !== 'train').map((s) => sampleOverlap(s, trainSet))

  const balance: ClassBalance[] = []
  for (const split of splits) {
    balance.push(classBalance(split, 'raw'))
    if (split.configs.some((c) => c.augment)) balance.push(classBalance(split, 'augmented'))
  }

  return {
    map_id_overlap: overlaps,
    split_duplicates: splits.map(splitDuplicates),
    hamming,
    train_unique_observations: trainSet?.size ?? null,
    sample_overlap,
    balance,
    hard_failures: hardFailures,
  }
}
