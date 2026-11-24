import type { GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import { generateMap } from '../benchmark/mapGenerator'
import { deriveSeed } from '../benchmark/prng'
import { toCsv } from '../telemetry/export'
import { mapId, snapshotMap } from '../telemetry/mapSnapshot'
import { COST_EPSILON, costToGoField, expertTrajectory, optimalActionMask } from './expert'
import { observe, transformAction, transformGoal, transformMask, transformWindow, validActionMask, windowActionMask } from './features'
import {
  GOAL_FEATURES,
  SYMMETRIES,
  WINDOW_CELLS,
  type ActionMask,
  type EpisodeRecord,
  type SampleRecord,
  type SplitConfig,
  type SplitName,
} from './schema'

/*
 * Imitation-learning dataset generation (docs/ML_DESIGN.md §4). Deterministic: no clock, no
 * Math.random; everything is a function of the split configs.
 *
 * Per (grid size, density index, map index) of a config, seed = deriveSeed(base_seed, size,
 * densityIndex, mapIndex) and the map comes from the benchmark's generateMap (uniform-random@1).
 * - failed generation → episode row only (generation_status 'failed'),
 * - unreachable goal → episode row only, 0 samples (a valid result, not an error),
 * - reachable → one sample per non-goal state on the A* path (step 0 … path_cells − 2), and with
 *   `augment` all 8 symmetric variants of each state, identity first.
 * Configs that share a split name append to the same split, in config order.
 *
 * Label invariants (expert ∈ optimal ⊆ valid, optimal non-empty, cost-to-go at the start equals
 * the A* cost, window-derived mask equals the map-derived mask) are checked for every state; a
 * violation is a program error and throws.
 */

/** Same cell size as benchmark v1, so map_ids are comparable with data/benchmarks for the leakage check. */
export const ML_CELL_SIZE_M = 0.5

export const SAMPLE_COLUMNS: readonly (keyof SampleRecord)[] = [
  'split',
  'map_seed',
  'map_id',
  'grid_size',
  'obstacle_density',
  'step_index',
  'col',
  'row',
  'goal_col',
  'goal_row',
  'symmetry',
  'expert_action',
  'optimal_mask',
  'valid_mask',
  'cost_to_go',
]

export const EPISODE_COLUMNS: readonly (keyof EpisodeRecord)[] = [
  'split',
  'map_seed',
  'map_id',
  'grid_size',
  'obstacle_density',
  'start_col',
  'start_row',
  'goal_col',
  'goal_row',
  'generation_status',
  'reachable',
  'optimal_cost',
  'path_cells',
  'states',
]

/** Obstacle layout of one successfully generated map (row-major, 1 = obstacle), for leakage checks. */
export interface MapLayout {
  readonly map_id: string
  readonly grid_size: number
  readonly cells: Uint8Array
}

export interface SplitData {
  readonly split: SplitName
  readonly configs: readonly SplitConfig[]
  readonly episodes: readonly EpisodeRecord[]
  readonly samples: readonly SampleRecord[]
  /** samples.length × WINDOW_CELLS bytes; row i belongs to samples[i]. */
  readonly windows: Uint8Array
  /** samples.length × GOAL_FEATURES values; row i belongs to samples[i]. */
  readonly goals: Float32Array
  readonly layouts: readonly MapLayout[]
}

export interface GenerationProgress {
  readonly split: SplitName
  readonly mapsDone: number
  readonly mapsTotal: number
}

/** Throws RangeError for a malformed config (a caller error, distinct from failed maps). */
export function validateSplitConfig(config: SplitConfig): void {
  const fail = (message: string) => {
    throw new RangeError(`invalid split config (${String(config.split)}): ${message}`)
  }
  if (!['train', 'val', 'test', 'test_ood'].includes(config.split)) fail(`unknown split "${String(config.split)}"`)
  if (!Number.isInteger(config.base_seed) || config.base_seed < 0 || config.base_seed >= 2 ** 32) fail(`base_seed must be a uint32, got ${config.base_seed}`)
  for (const size of config.grid_sizes) if (!Number.isInteger(size) || size < 1) fail(`grid size ${size} is not a positive integer`)
  // Out-of-range densities pass: the generator records them as failed maps.
  for (const density of config.obstacle_densities) if (!Number.isFinite(density)) fail(`density ${density} is not finite`)
  if (!Number.isInteger(config.maps_per_condition) || config.maps_per_condition < 0) fail('maps_per_condition must be a non-negative integer')
  if (typeof config.augment !== 'boolean') fail('augment must be a boolean')
}

class GrowableBytes {
  data = new Uint8Array(1 << 16)
  length = 0
  append(chunk: Uint8Array): void {
    if (this.length + chunk.length > this.data.length) {
      const next = new Uint8Array(Math.max(this.data.length * 2, this.length + chunk.length))
      next.set(this.data.subarray(0, this.length))
      this.data = next
    }
    this.data.set(chunk, this.length)
    this.length += chunk.length
  }
  result(): Uint8Array {
    return this.data.slice(0, this.length)
  }
}

class GrowableFloats {
  data = new Float32Array(1 << 14)
  length = 0
  append(chunk: Float32Array): void {
    if (this.length + chunk.length > this.data.length) {
      const next = new Float32Array(Math.max(this.data.length * 2, this.length + chunk.length))
      next.set(this.data.subarray(0, this.length))
      this.data = next
    }
    this.data.set(chunk, this.length)
    this.length += chunk.length
  }
  result(): Float32Array {
    return this.data.slice(0, this.length)
  }
}

interface SplitBuilder {
  split: SplitName
  configs: SplitConfig[]
  episodes: EpisodeRecord[]
  samples: SampleRecord[]
  windows: GrowableBytes
  goals: GrowableFloats
  layouts: MapLayout[]
}

function hasAction(mask: ActionMask, action: number): boolean {
  return (mask & (1 << action)) !== 0
}

function invariant(condition: boolean, message: () => string): void {
  if (!condition) throw new Error(`dataset invariant violated: ${message()}`)
}

/** Generates all configs; configs sharing a split name append to one split (first-appearance order). */
export function generateDataset(configs: readonly SplitConfig[], onProgress?: (progress: GenerationProgress) => void): SplitData[] {
  configs.forEach(validateSplitConfig)
  const builders = new Map<SplitName, SplitBuilder>()
  for (const config of configs) {
    let builder = builders.get(config.split)
    if (builder === undefined) {
      builder = { split: config.split, configs: [], episodes: [], samples: [], windows: new GrowableBytes(), goals: new GrowableFloats(), layouts: [] }
      builders.set(config.split, builder)
    }
    generateInto(config, builder, onProgress)
  }
  return [...builders.values()].map((b) => ({
    split: b.split,
    configs: b.configs,
    episodes: b.episodes,
    samples: b.samples,
    windows: b.windows.result(),
    goals: b.goals.result(),
    layouts: b.layouts,
  }))
}

export function generateSplit(config: SplitConfig, onProgress?: (progress: GenerationProgress) => void): SplitData {
  return generateDataset([config], onProgress)[0]
}

function generateInto(config: SplitConfig, builder: SplitBuilder, onProgress?: (progress: GenerationProgress) => void): void {
  builder.configs.push(config)
  const symmetries = config.augment ? SYMMETRIES.map((_, i) => i) : [0]
  const mapsTotal = config.grid_sizes.length * config.obstacle_densities.length * config.maps_per_condition
  let mapsDone = 0
  for (const size of config.grid_sizes) {
    for (let densityIndex = 0; densityIndex < config.obstacle_densities.length; densityIndex++) {
      const density = config.obstacle_densities[densityIndex]
      for (let mapIndex = 0; mapIndex < config.maps_per_condition; mapIndex++) {
        const seed = deriveSeed(config.base_seed, size, densityIndex, mapIndex)
        const base = { split: config.split, map_seed: seed, grid_size: size, obstacle_density: density }
        const generated = generateMap({ size, cellSizeM: ML_CELL_SIZE_M, density, seed })
        if (generated.status === 'failed') {
          builder.episodes.push({
            ...base,
            map_id: '',
            start_col: null,
            start_row: null,
            goal_col: null,
            goal_row: null,
            generation_status: 'failed',
            reachable: null,
            optimal_cost: null,
            path_cells: null,
            states: 0,
          })
        } else {
          const { map, start, goal } = generated
          const id = mapId(snapshotMap(map))
          builder.layouts.push({ map_id: id, grid_size: size, cells: map.cells.slice() })
          const expert = expertTrajectory(map, start, goal)
          invariant(expert.termination !== 'invalid_input', () => `generator produced an invalid start/goal on map ${id}`)
          const episode = {
            ...base,
            map_id: id,
            start_col: start.col,
            start_row: start.row,
            goal_col: goal.col,
            goal_row: goal.row,
            generation_status: 'ok' as const,
          }
          if (expert.termination !== 'found') {
            builder.episodes.push({ ...episode, reachable: false, optimal_cost: null, path_cells: null, states: 0 })
          } else {
            const field = costToGoField(map, goal)
            invariant(Math.abs(field[start.row * size + start.col] - expert.cost) <= COST_EPSILON, () => `cost-to-go at the start differs from the A* cost on map ${id}`)
            const states = expert.path.length - 1
            builder.episodes.push({ ...episode, reachable: true, optimal_cost: expert.cost, path_cells: expert.path.length, states })
            for (let step = 0; step < states; step++) {
              appendState(builder, symmetries, base, id, step, expert.path[step], goal, expert.actions[step], map, field)
            }
          }
        }
        mapsDone++
        onProgress?.({ split: config.split, mapsDone, mapsTotal })
      }
    }
  }
}

function appendState(
  builder: SplitBuilder,
  symmetries: readonly number[],
  base: { split: SplitName; map_seed: number; grid_size: number; obstacle_density: number },
  id: string,
  step: number,
  cell: GridCell,
  goal: GridCell,
  expertAction: SampleRecord['expert_action'],
  map: GridMap,
  field: Float64Array,
): void {
  const observation = observe(map, cell, goal)
  const valid = validActionMask(map, cell)
  const optimal = optimalActionMask(map, cell, field)
  const where = () => `map ${id} step ${step}`
  invariant(hasAction(optimal, expertAction), () => `expert action not optimal at ${where()}`)
  invariant((optimal & ~valid) === 0, () => `optimal mask not within the valid mask at ${where()}`)
  invariant(windowActionMask(observation.window) === valid, () => `window-derived mask differs from the map mask at ${where()}`)
  const costToGo = field[cell.row * map.spec.cols + cell.col]
  for (const s of symmetries) {
    builder.samples.push({
      ...base,
      map_id: id,
      step_index: step,
      col: cell.col,
      row: cell.row,
      goal_col: goal.col,
      goal_row: goal.row,
      symmetry: s,
      expert_action: transformAction(s, expertAction),
      optimal_mask: transformMask(s, optimal),
      valid_mask: transformMask(s, valid),
      cost_to_go: costToGo,
    })
    builder.windows.append(s === 0 ? observation.window : transformWindow(s, observation.window))
    builder.goals.append(s === 0 ? observation.goal : transformGoal(s, observation.goal))
  }
}

export function samplesToCsv(samples: readonly SampleRecord[]): string {
  return toCsv(samples, SAMPLE_COLUMNS)
}

export function episodesToCsv(episodes: readonly EpisodeRecord[]): string {
  return toCsv(episodes, EPISODE_COLUMNS)
}

/** goal.f32 bytes: little-endian float32 regardless of the platform's byte order. */
export function goalsToBytes(goals: Float32Array): Uint8Array {
  const bytes = new Uint8Array(goals.length * 4)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < goals.length; i++) view.setFloat32(i * 4, goals[i], true)
  return bytes
}

export function bytesToGoals(bytes: Uint8Array): Float32Array {
  if (bytes.length % 4 !== 0) throw new RangeError(`goal.f32 length ${bytes.length} is not a multiple of 4`)
  const goals = new Float32Array(bytes.length / 4)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < goals.length; i++) goals[i] = view.getFloat32(i * 4, true)
  return goals
}

/** Sanity check used by the CLI and tests: binary blocks match the sample count. */
export function blockSizesMatch(data: SplitData): boolean {
  return data.windows.length === data.samples.length * WINDOW_CELLS && data.goals.length === data.samples.length * GOAL_FEATURES
}
