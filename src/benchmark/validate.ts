import type { RecordedRun } from '../telemetry/recorder'
import type { BenchmarkConfig, MapRecord, PlanningRecord, TimingSample } from './schema'

/*
 * Consistency checks on a benchmark result. An empty list means every check passed; it does
 * not prove the timings are meaningful.
 *
 * Planning rows and timing samples are joined to maps by `random_seed` (unique per map in a
 * design; map_id alone is not, since two maps with the same layout but different start/goal
 * share it). Drive runs carry no seed, so they are matched to ok maps by output order and then
 * checked against that map's map_id, start and goal.
 */

/** Float noise allowed when comparing path costs built from sums of √2 (cell units). */
const COST_TOLERANCE = 1e-9
const MAP_ID_PATTERN = /^[0-9a-f]{8}$/

export interface BenchmarkIssue {
  readonly where: string
  readonly message: string
}

export interface BenchmarkData {
  readonly maps: readonly MapRecord[]
  readonly planning: readonly PlanningRecord[]
  readonly timings: readonly TimingSample[]
  readonly drives: readonly RecordedRun[]
}

export function validateBenchmark(config: BenchmarkConfig, data: BenchmarkData): BenchmarkIssue[] {
  const issues: BenchmarkIssue[] = []
  const report = (where: string, message: string) => issues.push({ where, message })
  const algorithms = config.algorithms.length

  const expectedMaps = config.grid_sizes.length * config.obstacle_densities.length * config.maps_per_condition
  if (data.maps.length !== expectedMaps) report('maps', `${data.maps.length} map records, design has ${expectedMaps}`)
  const okMaps = data.maps.filter((m) => m.generation_status === 'ok')
  if (data.planning.length !== okMaps.length * algorithms) {
    report('planning', `${data.planning.length} rows, expected ok maps × algorithms = ${okMaps.length * algorithms}`)
  }
  const expectedDrives = config.run_drives ? okMaps.length : 0
  if (data.drives.length !== expectedDrives) report('drives', `${data.drives.length} drives, expected ${expectedDrives}`)

  for (const m of data.maps) {
    const where = `map seed ${m.random_seed}`
    if (m.experiment_id !== config.experiment_id) report(where, 'experiment_id differs from the config')
    if (m.generation_status === 'ok') {
      if (!MAP_ID_PATTERN.test(m.map_id)) report(where, `map_id "${m.map_id}" is not 8 hex digits`)
      if (m.start_col === null || m.start_row === null || m.goal_col === null || m.goal_row === null) report(where, 'ok map without start/goal')
      if (m.reachable === null || m.start_goal_octile === null) report(where, 'ok map without reachable/start_goal_octile')
      if (m.failure_reason !== null) report(where, 'ok map with a failure_reason')
      if (m.obstacle_count === null || m.actual_density === null) report(where, 'ok map without obstacle_count/actual_density')
      else if (Math.abs(m.actual_density - m.obstacle_count / (m.grid_width * m.grid_height)) > 1e-12) {
        report(where, 'actual_density != obstacle_count / cells')
      }
    } else {
      if (m.map_id !== '' || m.reachable !== null || m.start_col !== null || m.obstacle_count !== null || m.actual_density !== null) {
        report(where, 'failed map with generated values')
      }
      if (!m.failure_reason) report(where, 'failed map without failure_reason')
    }
  }

  const seeds = new Set<number>()
  for (const m of data.maps) {
    if (seeds.has(m.random_seed)) report(`map seed ${m.random_seed}`, 'duplicate random_seed: rows cannot be joined to maps')
    seeds.add(m.random_seed)
  }
  const okSeeds = new Set(okMaps.map((m) => m.random_seed))
  const planningBySeed = groupBySeed(data.planning)
  const timingsBySeed = groupBySeed(data.timings)
  for (const seed of planningBySeed.keys()) {
    if (!okSeeds.has(seed)) report(`planning seed ${seed}`, 'planning rows for a map that is missing or failed')
  }
  for (const seed of timingsBySeed.keys()) {
    if (!okSeeds.has(seed)) report(`timing seed ${seed}`, 'timing samples for a map that is missing or failed')
  }
  okMaps.forEach((m, mapIndex) => {
    const rows = planningBySeed.get(m.random_seed) ?? []
    const samples = timingsBySeed.get(m.random_seed) ?? []
    if (rows.length !== algorithms) report(`map seed ${m.random_seed}`, `${rows.length} planning rows, expected ${algorithms}`)
    if (new Set(rows.map((r) => r.algorithm_key)).size !== rows.length) report(`map seed ${m.random_seed}`, 'duplicate algorithm_key in planning rows')
    let timedBatches = 0
    for (const row of rows) {
      const where = `map ${m.map_id} (seed ${m.random_seed}) ${row.algorithm_key}`
      if (row.map_id !== m.map_id) report(where, `planning row has map_id ${row.map_id}, map has ${m.map_id}`)
      if (row.experiment_id !== config.experiment_id) report(where, 'experiment_id differs from the config')
      if ((row.termination_reason === 'error') !== (row.error_message !== null)) report(where, 'error_message must be set exactly for error rows')
      if (row.path_found !== (row.termination_reason === 'found')) report(where, 'path_found must equal termination_reason = found')
      if (m.reachable === false && row.reference_cost !== null) report(where, 'reference_cost on an unreachable map')
      if (m.reachable === true && row.reference_cost === null) report(where, 'reference_cost missing on a reachable map')
      if (row.termination_reason === 'error') {
        if (row.timing_iterations !== null || row.planning_time_ms_median !== null || row.timing_repeats !== 0) report(where, 'error row was timed')
        continue
      }
      const w = row.heuristic_weight
      if (w === null) {
        report(where, 'heuristic_weight is null on a non-error row')
        continue
      }
      if (row.termination_reason === 'invalid_input') report(where, 'generated start/goal rejected as invalid_input')
      if (row.path_found !== m.reachable) report(where, `path_found ${row.path_found} but reference reachable ${m.reachable}`)
      if (row.path_found) {
        if (row.path_cost === null || row.path_cells === null || row.path_length_m === null) report(where, 'found without path fields')
        else {
          if (m.start_goal_octile !== null && row.path_cost < m.start_goal_octile - COST_TOLERANCE) report(where, 'path_cost below the octile lower bound')
          if (Math.abs(row.path_length_m - row.path_cost * m.cell_size_m) > COST_TOLERANCE) report(where, 'path_length_m != path_cost × cell_size_m')
        }
        if (row.optimality_gap === null) report(where, 'found path without optimality_gap')
        else {
          if (row.optimality_gap < -COST_TOLERANCE) report(where, `negative optimality_gap ${row.optimality_gap} (beats the Dijkstra reference)`)
          if (w <= 1 && row.optimality_gap > COST_TOLERANCE) report(where, `admissible search not optimal: gap ${row.optimality_gap}`)
          if (w > 1 && row.optimality_gap > w - 1 + COST_TOLERANCE) {
            report(where, `gap ${row.optimality_gap} exceeds the w − 1 bound`)
          }
        }
      } else if (row.path_cost !== null || row.path_cells !== null || row.optimality_gap !== null) {
        report(where, 'no path but path fields set')
      }
      if (config.timing_repeats === 0) {
        if (row.timing_iterations !== null || row.timing_repeats !== 0) report(where, 'timed although timing_repeats is 0')
      } else {
        if (row.timing_iterations === null || row.planning_time_ms_median === null) report(where, 'row not timed')
        else {
          if (row.timing_repeats !== config.timing_repeats) report(where, 'timing_repeats differs from the config')
          const { planning_time_ms_min: lo, planning_time_ms_median: med, planning_time_ms_mean: avg, planning_time_ms_p90: p90 } = row
          if (lo === null || avg === null || p90 === null || lo > med || med > p90 || lo > avg) report(where, 'timing summary out of order')
          timedBatches += config.timing_repeats
        }
      }
    }

    if (samples.length !== timedBatches) report(`map seed ${m.random_seed}`, `${samples.length} timing samples, expected ${timedBatches}`)
    const repeatsSeen = new Set<string>()
    for (const sample of samples) {
      const where = `timing seed ${m.random_seed} ${sample.algorithm_key} #${sample.repeat_index}`
      if (sample.map_id !== m.map_id) report(where, `timing sample has map_id ${sample.map_id}, map has ${m.map_id}`)
      const repeatKey = `${sample.algorithm_key}#${sample.repeat_index}`
      if (repeatsSeen.has(repeatKey)) report(where, 'duplicate timing sample')
      repeatsSeen.add(repeatKey)
      if (!Number.isInteger(sample.repeat_index) || sample.repeat_index < 0 || sample.repeat_index >= config.timing_repeats) {
        report(where, 'repeat_index outside [0, timing_repeats)')
      }
      if (!(sample.time_ms_per_search >= 0)) report(where, 'negative time_ms_per_search')
      if (sample.iterations < 1 || sample.iterations > config.max_batch_iterations) report(where, 'iterations outside [1, max_batch_iterations]')
      const row = rows.find((r) => r.algorithm_key === sample.algorithm_key)
      if (!row || row.timing_iterations !== sample.iterations) report(where, 'iterations differ from the planning row')
    }

    if (config.run_drives) {
      const drive = data.drives[mapIndex]
      if (drive) {
        const where = `drive ${drive.run_id}`
        const matches =
          drive.map_id === m.map_id &&
          drive.start_col === m.start_col &&
          drive.start_row === m.start_row &&
          drive.goal_col === m.goal_col &&
          drive.goal_row === m.goal_row
        if (!matches) report(where, 'drive does not match its map (map_id, start, goal)')
        if (drive.source !== 'auto' || drive.experiment_id !== config.experiment_id) report(where, 'drive is not an auto run of this experiment')
        if (drive.end_reason === 'error') report(where, `drive error: ${drive.error_message}`)
        if (drive.arrival_success !== m.reachable) report(where, `arrival_success ${drive.arrival_success} but reachable ${m.reachable}`)
        const astar = rows.find((r) => r.algorithm === 'astar' && r.termination_reason !== 'error')
        if (astar && (astar.path_length_m ?? null) !== null && drive.planned_path_length_m !== null) {
          if (Math.abs((astar.path_length_m as number) - drive.planned_path_length_m) > COST_TOLERANCE) {
            report(where, 'drive plan length differs from the A* planning row')
          }
        }
      }
    }
  })
  return issues
}

function groupBySeed<T extends { readonly random_seed: number }>(rows: readonly T[]): Map<number, T[]> {
  const groups = new Map<number, T[]>()
  for (const row of rows) {
    const group = groups.get(row.random_seed)
    if (group) group.push(row)
    else groups.set(row.random_seed, [row])
  }
  return groups
}
