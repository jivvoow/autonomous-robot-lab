import { describe, expect, it } from 'vitest'
import type { EpisodeRecord, SampleRecord, SplitConfig, SplitName } from './schema'
import { ACTIONS } from './schema'
import { generateDataset, type MapLayout, type SplitData } from './dataset'
import { transformMap } from './features'
import {
  BENCHMARK_V1_LABEL,
  classBalance,
  hammingDistance,
  layoutDistances,
  leakageReport,
  packBits,
  popcount32,
} from './leakage'

function layout(map_id: string, size: number, obstacles: number[]): MapLayout {
  const cells = new Uint8Array(size * size)
  for (const index of obstacles) cells[index] = 1
  return { map_id, grid_size: size, cells }
}

function layoutOnly(split: SplitName, layouts: MapLayout[]): SplitData {
  const episodes: EpisodeRecord[] = []
  const samples: SampleRecord[] = []
  return { split, configs: [], episodes, samples, windows: new Uint8Array(0), goals: new Float32Array(0), layouts }
}

describe('bit helpers', () => {
  it('popcount32 counts bits of any uint32', () => {
    expect(popcount32(0)).toBe(0)
    expect(popcount32(0xffffffff)).toBe(32)
    expect(popcount32(0x80000001)).toBe(2)
    expect(popcount32(0x0f0f0f0f)).toBe(16)
  })

  it('hammingDistance counts differing cells and may stop early above the limit', () => {
    const a = packBits(Uint8Array.from([1, 0, 1, 1, 0, ...new Array(40).fill(0)]))
    const b = packBits(Uint8Array.from([0, 0, 1, 0, 1, ...new Array(39).fill(0), 1]))
    expect(hammingDistance(a, b)).toBe(4)
    expect(hammingDistance(a, a)).toBe(0)
    expect(hammingDistance(a, b, 1)).toBeGreaterThan(1)
    expect(() => hammingDistance(a, new Uint32Array(1))).toThrow(RangeError)
  })
})

describe('layoutDistances', () => {
  it('finds minimum distances and near-duplicates within and across splits', () => {
    const train = layoutOnly('train', [layout('a', 4, [0, 1, 2]), layout('b', 4, [0, 1, 3]), layout('c', 4, [8, 9, 10, 11, 12])])
    const val = layoutOnly('val', [layout('d', 4, [0, 1, 2, 5]), layout('e', 5, [0])])
    const results = layoutDistances([train, val])
    const within = results.find((r) => r.a === 'train' && r.b === 'train')
    expect(within).toMatchObject({ grid_size: 4, pairs: 3, min_distance: 2, pairs_within_near_duplicate: 1 })
    const cross = results.find((r) => r.a === 'train' && r.b === 'val')
    expect(cross).toMatchObject({ grid_size: 4, pairs: 3, min_distance: 1, pairs_within_near_duplicate: 1 })
    // Size 5 exists only in val: no cross-split entry, and a single layout has no within pairs.
    expect(results.find((r) => r.a === 'val' && r.b === 'val' && r.grid_size === 5)).toMatchObject({ pairs: 0, min_distance: null })
    expect(results.some((r) => r.a === 'train' && r.b === 'val' && r.grid_size === 5)).toBe(false)
  })

  it('agrees with a brute-force minimum on generated layouts', () => {
    const [train, val] = generateDataset([
      { split: 'train', base_seed: 1, grid_sizes: [8], obstacle_densities: [0.1, 0.2], maps_per_condition: 6, augment: false },
      { split: 'val', base_seed: 2, grid_sizes: [8], obstacle_densities: [0.1, 0.2], maps_per_condition: 6, augment: false },
    ])
    let brute = Infinity
    let near = 0
    for (const x of train.layouts) {
      for (const y of val.layouts) {
        let d = 0
        for (let i = 0; i < x.cells.length; i++) if (x.cells[i] !== y.cells[i]) d++
        brute = Math.min(brute, d)
        if (d <= 2) near++
      }
    }
    const cross = layoutDistances([train, val]).find((r) => r.a === 'train' && r.b === 'val')
    expect(cross?.min_distance).toBe(brute)
    expect(cross?.pairs_within_near_duplicate).toBe(near)
    expect(cross?.pairs).toBe(train.layouts.length * val.layouts.length)
  })
})

describe('leakageReport', () => {
  const configs: SplitConfig[] = [
    { split: 'train', base_seed: 10, grid_sizes: [10], obstacle_densities: [0.1, 0.3], maps_per_condition: 4, augment: true },
    { split: 'val', base_seed: 20, grid_sizes: [10], obstacle_densities: [0.1, 0.3], maps_per_condition: 3, augment: false },
  ]

  it('passes for disjoint seeds and reports balance and overlap', () => {
    const splits = generateDataset(configs)
    const report = leakageReport(splits, new Set(['ffffffff']))
    expect(report.hard_failures).toEqual([])
    expect(report.map_id_overlap.map((o) => [o.a, o.b, o.shared])).toEqual([
      ['train', 'val', 0],
      ['train', BENCHMARK_V1_LABEL, 0],
      ['val', BENCHMARK_V1_LABEL, 0],
    ])
    expect(report.sample_overlap).toHaveLength(1)
    const overlap = report.sample_overlap[0]
    expect(overlap.samples).toBe(splits[1].samples.length)
    expect(overlap.in_train).toBeGreaterThanOrEqual(0)
    expect(overlap.in_train).toBeLessThanOrEqual(overlap.samples)
    expect(report.balance.map((b) => [b.split, b.scope])).toEqual([
      ['train', 'raw'],
      ['train', 'augmented'],
      ['val', 'raw'],
    ])
    expect(report.train_unique_observations).toBeGreaterThan(0)
    expect(report.train_unique_observations).toBeLessThanOrEqual(splits[0].samples.length)
  })

  it('fails on shared map_ids (between splits and with benchmark v1) and reports full sample overlap', () => {
    const [train] = generateDataset([configs[0]])
    const [copy] = generateDataset([{ ...configs[0], split: 'val', augment: false }])
    const report = leakageReport([train, copy], new Set([train.layouts[0].map_id]))
    expect(report.hard_failures.some((f) => f.includes('train ∩ val'))).toBe(true)
    expect(report.hard_failures.some((f) => f.includes(`train ∩ ${BENCHMARK_V1_LABEL}`))).toBe(true)
    expect(report.hard_failures.some((f) => f.includes('identical layout'))).toBe(true)
    expect(report.sample_overlap[0].share).toBe(1)
  })

  it('fails on a rotated copy of a training layout even though the map_ids differ', () => {
    const base = layout('a', 6, [0, 1, 7, 20])
    const rotated = transformMap(1, { spec: { cols: 6, rows: 6, cellSize: 1 }, cells: base.cells })
    const report = leakageReport([layoutOnly('train', [base]), layoutOnly('test', [{ map_id: 'b', grid_size: 6, cells: rotated.cells.slice() }])], new Set())
    expect(report.hamming.find((h) => h.a === 'train' && h.b === 'test')).toMatchObject({ min_distance_any_symmetry: 0 })
    expect(report.hard_failures.some((f) => f.includes('symmetric copy'))).toBe(true)
  })

  it('does not fail on duplicates inside one split', () => {
    const report = leakageReport([layoutOnly('train', [layout('a', 4, [0]), layout('a', 4, [0])])], new Set())
    expect(report.hard_failures).toEqual([])
    expect(report.split_duplicates[0]).toEqual({ split: 'train', maps: 2, unique_map_ids: 1, duplicate_maps: 1 })
  })

  it('rejects duplicate split names', () => {
    expect(() => leakageReport([layoutOnly('val', []), layoutOnly('val', [])], new Set())).toThrow(RangeError)
  })
})

describe('classBalance', () => {
  it('counts every sample once; augmentation balances orthogonal and diagonal classes exactly', () => {
    const [train] = generateDataset([{ split: 'train', base_seed: 3, grid_sizes: [15], obstacle_densities: [0.2], maps_per_condition: 5, augment: true }])
    const raw = classBalance(train, 'raw')
    const augmented = classBalance(train, 'augmented')
    const total = (counts: Readonly<Record<string, number>>) => Object.values(counts).reduce((a, b) => a + b, 0)
    expect(total(raw.action_counts)).toBe(raw.samples)
    expect(augmented.samples).toBe(raw.samples * 8)
    expect(total(augmented.action_counts)).toBe(augmented.samples)
    // Each state's 8 symmetric copies hit every orthogonal (or every diagonal) action exactly twice.
    const orth = ACTIONS.filter((a) => a.dCol === 0 || a.dRow === 0).map((a) => augmented.action_counts[a.name])
    const diag = ACTIONS.filter((a) => a.dCol !== 0 && a.dRow !== 0).map((a) => augmented.action_counts[a.name])
    expect(new Set(orth).size).toBe(1)
    expect(new Set(diag).size).toBe(1)
    expect(augmented.orthogonal_share).toBeCloseTo(raw.orthogonal_share ?? NaN, 12)
    expect((raw.orthogonal_share ?? 0) + (raw.diagonal_share ?? 0)).toBeCloseTo(1, 12)
    expect(raw.mean_optimal_actions).toBeGreaterThanOrEqual(1)
  })

  it('returns null shares for an empty split', () => {
    const empty = classBalance(layoutOnly('test', []), 'raw')
    expect(empty).toMatchObject({ samples: 0, orthogonal_share: null, mean_valid_actions: null })
  })
})
