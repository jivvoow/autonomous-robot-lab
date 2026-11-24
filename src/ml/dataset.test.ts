import { describe, expect, it } from 'vitest'
import { generateMap } from '../benchmark/mapGenerator'
import { parseCsv } from '../benchmark/export'
import { mapId, snapshotMap } from '../telemetry/mapSnapshot'
import {
  blockSizesMatch,
  bytesToGoals,
  EPISODE_COLUMNS,
  episodesToCsv,
  generateDataset,
  generateSplit,
  goalsToBytes,
  ML_CELL_SIZE_M,
  SAMPLE_COLUMNS,
  samplesToCsv,
  validateSplitConfig,
} from './dataset'
import { applySymmetry, observe } from './features'
import { GOAL_FEATURES, SYMMETRIES, WINDOW_CELLS, type SplitConfig } from './schema'

const SMALL: SplitConfig = { split: 'train', base_seed: 12345, grid_sizes: [12, 20], obstacle_densities: [0.1, 0.4], maps_per_condition: 4, augment: true }
const SMALL_VAL: SplitConfig = { ...SMALL, split: 'val', base_seed: 54321, augment: false }

describe('generateSplit', () => {
  const data = generateSplit(SMALL)

  it('writes one row per (path state, symmetry) and consistent episodes', () => {
    expect(data.episodes).toHaveLength(2 * 2 * 4)
    expect(blockSizesMatch(data)).toBe(true)
    let expectedSamples = 0
    for (const episode of data.episodes) {
      expect(episode.generation_status).toBe('ok')
      if (episode.reachable) {
        expect(episode.states).toBe((episode.path_cells ?? NaN) - 1)
        expect(episode.optimal_cost).not.toBeNull()
      } else {
        expect(episode.states).toBe(0)
        expect(episode.path_cells).toBeNull()
        expect(episode.optimal_cost).toBeNull()
      }
      expectedSamples += episode.states * SYMMETRIES.length
      const rows = data.samples.filter((s) => s.map_seed === episode.map_seed)
      expect(rows).toHaveLength(episode.states * SYMMETRIES.length)
    }
    expect(data.samples).toHaveLength(expectedSamples)
    // Density 0.4 should leave some maps unreachable so that branch is covered.
    expect(data.episodes.some((e) => e.reachable === false)).toBe(true)
  })

  it('orders rows by state with symmetry 0 first and step indices 0..states-1', () => {
    data.samples.forEach((sample, i) => expect(sample.symmetry).toBe(i % SYMMETRIES.length))
    for (const episode of data.episodes) {
      const steps = data.samples.filter((s) => s.map_seed === episode.map_seed && s.symmetry === 0).map((s) => s.step_index)
      expect(steps).toEqual(Array.from({ length: episode.states }, (_, i) => i))
      if (episode.states > 0) {
        const first = data.samples.find((s) => s.map_seed === episode.map_seed && s.step_index === 0)
        expect(first?.col).toBe(episode.start_col)
        expect(first?.row).toBe(episode.start_row)
        expect(Math.abs((first?.cost_to_go ?? NaN) - (episode.optimal_cost ?? NaN))).toBeLessThan(1e-9)
      }
    }
  })

  it('stores binary rows equal to recomputed, transformed observations with labels inside the masks', () => {
    data.samples.forEach((sample, i) => {
      if (i % 5 !== 0) return
      const generated = generateMap({ size: sample.grid_size, cellSizeM: ML_CELL_SIZE_M, density: sample.obstacle_density, seed: sample.map_seed })
      if (generated.status !== 'ok') throw new Error(generated.reason)
      expect(mapId(snapshotMap(generated.map))).toBe(sample.map_id)
      const expected = applySymmetry(sample.symmetry, observe(generated.map, { col: sample.col, row: sample.row }, { col: sample.goal_col, row: sample.goal_row }))
      expect(Array.from(data.windows.subarray(i * WINDOW_CELLS, (i + 1) * WINDOW_CELLS))).toEqual(Array.from(expected.window))
      expect(Array.from(data.goals.subarray(i * GOAL_FEATURES, (i + 1) * GOAL_FEATURES))).toEqual(Array.from(expected.goal))
      expect(sample.optimal_mask & (1 << sample.expert_action)).not.toBe(0)
      expect(sample.optimal_mask & ~sample.valid_mask).toBe(0)
    })
  })

  it('cost_to_go strictly decreases along each path', () => {
    for (const episode of data.episodes) {
      const costs = data.samples.filter((s) => s.map_seed === episode.map_seed && s.symmetry === 0).map((s) => s.cost_to_go)
      for (let i = 1; i < costs.length; i++) expect(costs[i]).toBeLessThan(costs[i - 1])
    }
  })

  it('is deterministic: two generations are byte-identical', () => {
    const again = generateSplit(SMALL)
    expect(again.windows).toEqual(data.windows)
    expect(again.goals).toEqual(data.goals)
    expect(samplesToCsv(again.samples)).toBe(samplesToCsv(data.samples))
    expect(episodesToCsv(again.episodes)).toBe(episodesToCsv(data.episodes))
    expect(goalsToBytes(again.goals)).toEqual(goalsToBytes(data.goals))
  })
})

describe('generateDataset', () => {
  it('appends configs with the same split name and records failed maps', () => {
    const ood1: SplitConfig = { split: 'test_ood', base_seed: 1, grid_sizes: [10], obstacle_densities: [0.2], maps_per_condition: 2, augment: false }
    // 2x2 at density 0.9 leaves no free cell for start and goal → generation fails.
    const ood2: SplitConfig = { split: 'test_ood', base_seed: 2, grid_sizes: [2], obstacle_densities: [0.9], maps_per_condition: 3, augment: false }
    const splits = generateDataset([ood1, SMALL_VAL, ood2])
    expect(splits.map((s) => s.split)).toEqual(['test_ood', 'val'])
    const ood = splits[0]
    expect(ood.configs).toEqual([ood1, ood2])
    expect(ood.episodes).toHaveLength(5)
    const failed = ood.episodes.slice(2)
    for (const episode of failed) {
      expect(episode.generation_status).toBe('failed')
      expect(episode.map_id).toBe('')
      expect(episode.reachable).toBeNull()
      expect(episode.states).toBe(0)
    }
    expect(ood.layouts).toHaveLength(2)
    expect(blockSizesMatch(ood)).toBe(true)
    expect(splits[1].samples.every((s) => s.symmetry === 0)).toBe(true)
  })

  it('rejects malformed configs', () => {
    expect(() => validateSplitConfig({ ...SMALL, base_seed: -1 })).toThrow(RangeError)
    expect(() => validateSplitConfig({ ...SMALL, grid_sizes: [0] })).toThrow(RangeError)
    expect(() => validateSplitConfig({ ...SMALL, maps_per_condition: 1.5 })).toThrow(RangeError)
    expect(() => validateSplitConfig({ ...SMALL, obstacle_densities: [NaN] })).toThrow(RangeError)
    expect(() => generateDataset([{ ...SMALL, split: 'nope' as 'train' }])).toThrow(RangeError)
  })
})

describe('export helpers', () => {
  it('writes headers in schema order and parses back to the same row count', () => {
    const data = generateSplit(SMALL_VAL)
    const samples = parseCsv(samplesToCsv(data.samples))
    expect(samples[0]).toEqual([...SAMPLE_COLUMNS])
    expect(samples).toHaveLength(data.samples.length + 1)
    const episodes = parseCsv(episodesToCsv(data.episodes))
    expect(episodes[0]).toEqual([...EPISODE_COLUMNS])
    expect(episodes).toHaveLength(data.episodes.length + 1)
  })

  it('encodes goal floats as little-endian float32 and round-trips', () => {
    const goals = Float32Array.of(1, -0.5, 0.1)
    const bytes = goalsToBytes(goals)
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x00, 0x00, 0x80, 0x3f])
    expect(Array.from(bytes.subarray(4, 8))).toEqual([0x00, 0x00, 0x00, 0xbf])
    expect(bytesToGoals(bytes)).toEqual(goals)
    expect(() => bytesToGoals(new Uint8Array(3))).toThrow(RangeError)
  })
})
