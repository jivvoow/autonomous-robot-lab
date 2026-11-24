import type { GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import { heuristicWeight, search } from '../pathfinding/search'
import type { SearchOptions, SearchResult } from '../pathfinding/types'
import { simulateDrive } from '../telemetry/driveSim'
import { mapId, snapshotMap } from '../telemetry/mapSnapshot'
import type { RecordedRun, RecorderSnapshot } from '../telemetry/recorder'
import type { MapSnapshot } from '../telemetry/schema'
import { generateMap } from './mapGenerator'
import { createRng, deriveSeed, randomInt } from './prng'
import { MAP_GENERATOR_VERSION, type AlgorithmConfig, type BenchmarkConfig, type MapRecord, type PlanningRecord, type TimingSample } from './schema'
import { mean, median, min, quantile } from './stats'

/*
 * Navigation benchmark runner. Environment-agnostic: no Node or DOM APIs, no Date or
 * Math.random; the only source of time is the injected `hooks.now`. Everything except the
 * timing numbers is a deterministic function of the config.
 *
 * Per map (seed = deriveSeed(base_seed, size, densityIndex, mapIndex)):
 * 1. Dijkstra reference search (untimed) → `reachable` and `reference_cost`.
 * 2. Correctness pass per algorithm (untimed, one search) → path/cost/stats fields.
 *    A throw is a program error: termination 'error', nulls, not timed; the run continues.
 * 3. Timing pass per algorithm, in a seeded-shuffled order: calibrate the batch size by doubling
 *    it until one batch lasts at least `min_batch_ms`, then time `timing_repeats` batches of that
 *    size. Every batch is kept as a TimingSample.
 * 4. Optional deterministic headless drive (A*, same kinematics as the 3D view).
 */

const TIMING_P = 0.9
/** Fixed warmup map, generated from the base seed. */
const WARMUP_MAP_SIZE = 50
const WARMUP_MAP_DENSITY = 0.2
/** Salts so warmup and shuffle streams never coincide with a map's own seed. */
const WARMUP_SEED_SALT = 0x57a2
const SHUFFLE_SEED_SALT = 0x5f1e
const SQRT2 = Math.SQRT2

export interface BenchmarkProgress {
  phase: 'warmup' | 'maps'
  done: number
  total: number
}

export interface BenchmarkHooks {
  /** Monotonic ms clock, e.g. performance.now. */
  now: () => number
  onProgress?: (progress: BenchmarkProgress) => void
  /**
   * Called with every full drive snapshot (run + samples) before the samples are dropped,
   * so a caller can validate or store them.
   */
  onDrive?: (snapshot: RecorderSnapshot) => void
}

export interface BenchmarkResult {
  maps: MapRecord[]
  planning: PlanningRecord[]
  timings: TimingSample[]
  /** Run summaries from simulateDrive (source 'auto', experiment_id set); [] when run_drives is false. */
  drives: RecordedRun[]
  /** Layout of every successfully generated map. */
  layouts: { map_id: string; snapshot: MapSnapshot }[]
}

/** Stable label: 'astar', 'dijkstra', 'weighted-astar-w1.5'. */
export function algorithmKey(config: AlgorithmConfig): string {
  return config.algorithm === 'weighted-astar' ? `weighted-astar-w${String(config.weight)}` : config.algorithm
}

/** Octile distance in cell units: the 8-connected lower bound on path cost. */
export function octileDistance(a: GridCell, b: GridCell): number {
  const dx = Math.abs(a.col - b.col)
  const dy = Math.abs(a.row - b.row)
  return dx + dy + (SQRT2 - 2) * Math.min(dx, dy)
}

/** Written to by every timed search so the JIT can't drop the work as dead code. */
const SINK = { value: 0 }

function consume(result: SearchResult): void {
  SINK.value = (SINK.value + result.stats.nodesExpanded + (result.path?.length ?? 0)) | 0
}

function isNonNegativeInteger(value: number): boolean {
  return Number.isInteger(value) && value >= 0
}

/** Throws RangeError for a malformed config (a caller error, distinct from per-map results). */
export function validateConfig(config: BenchmarkConfig): void {
  const fail = (message: string) => {
    throw new RangeError(`invalid benchmark config: ${message}`)
  }
  if (typeof config.experiment_id !== 'string' || config.experiment_id === '') fail('experiment_id must be a non-empty string')
  if (!Number.isInteger(config.base_seed) || config.base_seed < 0 || config.base_seed >= 2 ** 32) {
    fail(`base_seed must be an integer in [0, 2^32), got ${config.base_seed}`)
  }
  for (const size of config.grid_sizes) if (!Number.isInteger(size) || size < 1) fail(`grid size ${size} is not a positive integer`)
  if (!Number.isFinite(config.cell_size_m) || config.cell_size_m <= 0) fail(`cell_size_m must be > 0, got ${config.cell_size_m}`)
  // Out-of-range densities are allowed through: the generator records them as failed maps.
  for (const density of config.obstacle_densities) if (!Number.isFinite(density)) fail(`density ${density} is not finite`)
  if (!isNonNegativeInteger(config.maps_per_condition)) fail('maps_per_condition must be a non-negative integer')
  if (config.algorithms.length === 0) fail('algorithms must not be empty')
  const keys = new Set<string>()
  for (const algorithm of config.algorithms) {
    if (algorithm.algorithm === 'weighted-astar' && (typeof algorithm.weight !== 'number' || !Number.isFinite(algorithm.weight))) {
      fail('weighted-astar needs a finite numeric weight')
    }
    const key = algorithmKey(algorithm)
    if (keys.has(key)) fail(`duplicate algorithm ${key}`)
    keys.add(key)
  }
  if (!isNonNegativeInteger(config.warmup_searches)) fail('warmup_searches must be a non-negative integer')
  if (!isNonNegativeInteger(config.timing_repeats)) fail('timing_repeats must be a non-negative integer')
  if (!Number.isFinite(config.min_batch_ms) || config.min_batch_ms < 0) fail('min_batch_ms must be >= 0')
  if (!Number.isInteger(config.max_batch_iterations) || config.max_batch_iterations < 1) fail('max_batch_iterations must be >= 1')
}

function searchOptions(config: AlgorithmConfig): SearchOptions {
  return config.weight === undefined ? { algorithm: config.algorithm } : { algorithm: config.algorithm, weight: config.weight }
}

/** Canonical JSON of the config (fixed key order). */
function algorithmParameters(config: AlgorithmConfig): string {
  return JSON.stringify(config.weight === undefined ? { algorithm: config.algorithm } : { algorithm: config.algorithm, weight: config.weight })
}

/** Duration of `fn` on the injected clock; a clock running backwards is a program error. */
function elapsed(now: () => number, fn: () => void): number {
  const t0 = now()
  fn()
  const ms = now() - t0
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`clock returned an invalid duration: ${ms} ms`)
  return ms
}

interface PreparedMap {
  readonly map: GridMap
  readonly start: GridCell
  readonly goal: GridCell
}

export function runBenchmark(config: BenchmarkConfig, hooks: BenchmarkHooks): BenchmarkResult {
  validateConfig(config)
  const { now } = hooks
  const experimentId = config.experiment_id
  const result: BenchmarkResult = { maps: [], planning: [], timings: [], drives: [], layouts: [] }

  warmup(config, hooks)

  const totalMaps = config.grid_sizes.length * config.obstacle_densities.length * config.maps_per_condition
  let mapsDone = 0
  hooks.onProgress?.({ phase: 'maps', done: 0, total: totalMaps })

  for (const size of config.grid_sizes) {
    for (let densityIndex = 0; densityIndex < config.obstacle_densities.length; densityIndex++) {
      const density = config.obstacle_densities[densityIndex]
      for (let mapIndex = 0; mapIndex < config.maps_per_condition; mapIndex++) {
        const seed = deriveSeed(config.base_seed, size, densityIndex, mapIndex)
        const generated = generateMap({ size, cellSizeM: config.cell_size_m, density, seed })
        const base = {
          experiment_id: experimentId,
          map_id: '',
          random_seed: seed,
          grid_width: size,
          grid_height: size,
          cell_size_m: config.cell_size_m,
          obstacle_density: density,
        }

        if (generated.status === 'failed') {
          result.maps.push({
            ...base,
            obstacle_count: null,
            actual_density: null,
            start_col: null,
            start_row: null,
            goal_col: null,
            goal_row: null,
            start_goal_octile: null,
            reachable: null,
            map_generation_method: MAP_GENERATOR_VERSION,
            generation_status: 'failed',
            failure_reason: generated.reason,
          })
        } else {
          const { map, start, goal, obstacleCount } = generated
          const snapshot = snapshotMap(map)
          const id = mapId(snapshot)
          const reference = referenceSearch(map, start, goal)
          result.maps.push({
            ...base,
            map_id: id,
            obstacle_count: obstacleCount,
            actual_density: obstacleCount / (size * size),
            start_col: start.col,
            start_row: start.row,
            goal_col: goal.col,
            goal_row: goal.row,
            start_goal_octile: octileDistance(start, goal),
            reachable: reference.termination === 'found',
            map_generation_method: MAP_GENERATOR_VERSION,
            generation_status: 'ok',
            failure_reason: null,
          })
          result.layouts.push({ map_id: id, snapshot })

          const prepared: PreparedMap = { map, start, goal }
          const records = config.algorithms.map((algorithm) =>
            correctnessPass(config, prepared, id, seed, size, density, algorithm, reference.cost),
          )
          timingPass(config, prepared, id, seed, records, result.timings, now)
          result.planning.push(...records.map((entry) => entry.record))

          if (config.run_drives) {
            const drive = simulateDrive({
              map,
              start,
              goal,
              runIdPrefix: `${experimentId}-g${size}-d${densityIndex}-m${mapIndex}`,
              experimentId,
            })
            hooks.onDrive?.(drive)
            result.drives.push(...drive.runs)
          }
        }
        mapsDone++
        hooks.onProgress?.({ phase: 'maps', done: mapsDone, total: totalMaps })
      }
    }
  }
  return result
}

function warmup(config: BenchmarkConfig, hooks: BenchmarkHooks): void {
  const total = config.warmup_searches * config.algorithms.length
  hooks.onProgress?.({ phase: 'warmup', done: 0, total })
  if (total === 0) return
  const generated = generateMap({
    size: WARMUP_MAP_SIZE,
    cellSizeM: config.cell_size_m,
    density: WARMUP_MAP_DENSITY,
    seed: deriveSeed(config.base_seed, WARMUP_SEED_SALT),
  })
  if (generated.status === 'failed') throw new Error(`warmup map generation failed: ${generated.reason}`)
  let done = 0
  for (const algorithm of config.algorithms) {
    const options = searchOptions(algorithm)
    for (let i = 0; i < config.warmup_searches; i++) {
      try {
        consume(search(generated.map, generated.start, generated.goal, options))
      } catch {
        // A config that throws is recorded as 'error' rows in the correctness pass; nothing to warm up.
        break
      }
    }
    done += config.warmup_searches
    hooks.onProgress?.({ phase: 'warmup', done, total })
  }
}

/** Untimed Dijkstra on the same map: the verified optimum. Throws if the generator's start/goal are invalid. */
function referenceSearch(map: GridMap, start: GridCell, goal: GridCell): SearchResult {
  const reference = search(map, start, goal, { algorithm: 'dijkstra' })
  if (reference.termination === 'invalid_input') {
    throw new Error(`reference search rejected generated start/goal (${start.col},${start.row}) → (${goal.col},${goal.row})`)
  }
  return reference
}

interface PlanningEntry {
  readonly algorithm: AlgorithmConfig
  readonly key: string
  /** Mutable until the timing pass has filled the timing fields. */
  record: PlanningRecord
  readonly timed: boolean
}

function correctnessPass(
  config: BenchmarkConfig,
  { map, start, goal }: PreparedMap,
  id: string,
  seed: number,
  size: number,
  density: number,
  algorithm: AlgorithmConfig,
  referenceCost: number | null,
): PlanningEntry {
  const key = algorithmKey(algorithm)
  const common = {
    experiment_id: config.experiment_id,
    map_id: id,
    random_seed: seed,
    grid_width: size,
    obstacle_density: density,
    algorithm: algorithm.algorithm,
    algorithm_key: key,
  }
  const untimed = {
    timing_iterations: null,
    timing_repeats: 0,
    planning_time_ms_median: null,
    planning_time_ms_mean: null,
    planning_time_ms_min: null,
    planning_time_ms_p90: null,
  }

  // null = the configuration itself was rejected (e.g. Weighted A* with w < 1).
  let weight: number | null = null
  let outcome: SearchResult
  try {
    weight = heuristicWeight(searchOptions(algorithm))
    outcome = search(map, start, goal, searchOptions(algorithm))
  } catch (error) {
    const record: PlanningRecord = {
      ...common,
      heuristic_weight: weight,
      algorithm_parameters: algorithmParameters(algorithm),
      termination_reason: 'error',
      error_message: error instanceof Error ? error.message : String(error),
      path_found: false,
      path_cost: null,
      path_length_m: null,
      path_cells: null,
      nodes_expanded: null,
      nodes_generated: null,
      reference_cost: referenceCost,
      optimality_gap: null,
      ...untimed,
    }
    return { algorithm, key, record, timed: false }
  }

  const cost = outcome.cost
  const gap = cost !== null && referenceCost !== null && referenceCost > 0 ? (cost - referenceCost) / referenceCost : null
  const record: PlanningRecord = {
    ...common,
    heuristic_weight: weight,
    algorithm_parameters: algorithmParameters(algorithm),
    termination_reason: outcome.termination,
    error_message: null,
    path_found: outcome.termination === 'found',
    path_cost: cost,
    path_length_m: cost === null ? null : cost * map.spec.cellSize,
    path_cells: outcome.path === null ? null : outcome.path.length,
    nodes_expanded: outcome.stats.nodesExpanded,
    nodes_generated: outcome.stats.nodesGenerated,
    reference_cost: referenceCost,
    optimality_gap: gap,
    ...untimed,
  }
  return { algorithm, key, record, timed: config.timing_repeats > 0 }
}

/**
 * Times every non-error algorithm on this map in a seeded-shuffled order (so no algorithm is
 * systematically measured first or last) and fills the timing summary of its record.
 */
function timingPass(
  config: BenchmarkConfig,
  { map, start, goal }: PreparedMap,
  id: string,
  mapSeed: number,
  entries: PlanningEntry[],
  timings: TimingSample[],
  now: () => number,
): void {
  const order = entries.map((_, i) => i)
  const rng = createRng(deriveSeed(mapSeed, SHUFFLE_SEED_SALT))
  for (let i = order.length - 1; i > 0; i--) {
    const j = randomInt(rng, i + 1)
    const tmp = order[i]
    order[i] = order[j]
    order[j] = tmp
  }

  for (const index of order) {
    const entry = entries[index]
    if (!entry.timed) continue
    const options = searchOptions(entry.algorithm)
    const once = () => consume(search(map, start, goal, options))

    const iterations = calibrateBatchSize(now, once, config.min_batch_ms, config.max_batch_iterations)

    const perSearch: number[] = []
    for (let repeat = 0; repeat < config.timing_repeats; repeat++) {
      const batchMs = elapsed(now, () => {
        for (let k = 0; k < iterations; k++) once()
      })
      const timeMsPerSearch = batchMs / iterations
      perSearch.push(timeMsPerSearch)
      timings.push({
        experiment_id: config.experiment_id,
        map_id: id,
        random_seed: mapSeed,
        algorithm_key: entry.key,
        repeat_index: repeat,
        iterations,
        time_ms_per_search: timeMsPerSearch,
      })
    }
    entry.record = {
      ...entry.record,
      timing_iterations: iterations,
      timing_repeats: config.timing_repeats,
      planning_time_ms_median: median(perSearch),
      planning_time_ms_mean: mean(perSearch),
      planning_time_ms_min: min(perSearch),
      planning_time_ms_p90: quantile(perSearch, TIMING_P),
    }
  }
}

/**
 * Smallest power-of-two batch size (capped at `maxIterations`) whose batch took at least
 * `minBatchMs`. Timing whole batches instead of single searches keeps the estimate valid when
 * the clock is coarser than one search (browser timers are ~0.1 ms; a 20×20 A* is microseconds),
 * which with single-search calibration read as 0 and pushed every batch to the cap.
 */
export function calibrateBatchSize(now: () => number, once: () => void, minBatchMs: number, maxIterations: number): number {
  let size = 1
  for (;;) {
    const batchMs = elapsed(now, () => {
      for (let k = 0; k < size; k++) once()
    })
    if (batchMs >= minBatchMs || size >= maxIterations) return size
    size = Math.min(size * 2, maxIterations)
  }
}
