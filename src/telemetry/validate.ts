import { cellToWorld } from '../map/coordinates'
import { ROBOT_LIMITS } from '../simulation/motion'
import { mapId } from './mapSnapshot'
import { TELEMETRY_SCHEMA_VERSION, type DriveDataset, type DriveSample } from './schema'

/*
 * Consistency checks on an exported dataset (invariants from docs/DATA_SCHEMA.md).
 * An empty result means every check passed; it does not prove the values are physically right.
 */

/** Tolerance for float comparisons of seconds and meters. */
const EPSILON = 1e-6
/** Arrival places the robot exactly on the goal center; allow only float noise. */
const GOAL_TOLERANCE_M = 1e-6
const DISTANCE_TOLERANCE_M = 1e-9

export interface ValidationIssue {
  run_id: string | null
  message: string
}

export function validateDataset(dataset: DriveDataset): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const report = (run_id: string | null, message: string) => issues.push({ run_id, message })

  if (dataset.schema_version !== TELEMETRY_SCHEMA_VERSION) {
    report(null, `schema_version ${dataset.schema_version} != ${TELEMETRY_SCHEMA_VERSION}`)
  }

  const samplesByRun = new Map<string, DriveSample[]>()
  for (const run of dataset.runs) {
    if (samplesByRun.has(run.run_id)) report(run.run_id, 'duplicate run_id')
    else samplesByRun.set(run.run_id, [])
  }
  for (const sample of dataset.samples) {
    const list = samplesByRun.get(sample.run_id)
    if (list) list.push(sample)
    else report(sample.run_id, 'sample references an unknown run_id')
  }

  const checkedRuns = new Set<string>()
  for (const run of dataset.runs) {
    if (checkedRuns.has(run.run_id)) continue
    checkedRuns.add(run.run_id)
    const fail = (message: string) => report(run.run_id, message)
    const samples = samplesByRun.get(run.run_id) ?? []
    const { map } = run

    if (map.grid_width !== run.grid_width || map.grid_height !== run.grid_height || map.cell_size_m !== run.cell_size_m) {
      fail('map dimensions differ from the run columns')
    }
    if (run.map_id !== mapId(map)) fail(`map_id ${run.map_id} != hash of map (${mapId(map)})`)
    if (run.obstacle_count !== map.obstacles.length) {
      fail(`obstacle_count ${run.obstacle_count} != map obstacles (${map.obstacles.length})`)
    }

    if (run.sample_count !== samples.length) fail(`sample_count ${run.sample_count} != samples (${samples.length})`)
    if (run.arrival_success !== (run.end_reason === 'arrived')) fail('arrival_success must be true exactly when end_reason is arrived')
    if ((run.error_message !== null) !== (run.end_reason === 'error')) {
      fail('error_message must be set exactly when end_reason is error')
    }
    if (run.travel_time_s > run.elapsed_time_s + EPSILON) fail('travel_time_s exceeds elapsed_time_s')
    if (run.paused_time_s > run.elapsed_time_s + EPSILON) fail('paused_time_s exceeds elapsed_time_s')
    if (run.travel_time_s + run.paused_time_s > run.elapsed_time_s + EPSILON) {
      fail('travel_time_s + paused_time_s exceeds elapsed_time_s')
    }
    if (run.source === 'auto') {
      if (run.paused_time_s !== 0) fail('auto run has non-zero paused_time_s')
      if (run.started_at !== null) fail('auto run has a wall-clock started_at')
      if (run.end_reason === 'no_path' && run.planned_path_length_m !== null) {
        fail('no_path run has a planned_path_length_m')
      }
    }

    const halfWidth = (run.grid_width * run.cell_size_m) / 2
    const halfDepth = (run.grid_height * run.cell_size_m) / 2
    let previous: DriveSample | null = null
    for (const sample of samples) {
      const at = `sample at ${sample.elapsed_time_ms} ms`
      if (Math.abs(sample.position_x) > halfWidth + EPSILON || Math.abs(sample.position_z) > halfDepth + EPSILON) {
        fail(`${at}: position outside the grid`)
      }
      if (sample.linear_speed_mps > ROBOT_LIMITS.maxSpeed + EPSILON) {
        fail(`${at}: linear_speed_mps ${sample.linear_speed_mps} exceeds max speed ${ROBOT_LIMITS.maxSpeed}`)
      }
      if (sample.linear_speed_mps < 0) fail(`${at}: negative linear_speed_mps`)
      if (sample.replan_count > run.replan_count) fail(`${at}: replan_count above the run total`)
      if (sample.elapsed_time_ms > run.elapsed_time_s * 1000 + EPSILON) fail(`${at}: after the run's elapsed time`)
      if (previous) {
        if (sample.elapsed_time_ms < previous.elapsed_time_ms) fail(`${at}: elapsed_time_ms decreases`)
        if (sample.cumulative_distance_m < previous.cumulative_distance_m) fail(`${at}: cumulative_distance_m decreases`)
        if (sample.replan_count < previous.replan_count) fail(`${at}: replan_count decreases`)
      } else if (sample.elapsed_time_ms !== 0 || sample.cumulative_distance_m !== 0) {
        fail('first sample is not at 0 ms with 0 distance')
      }
      previous = sample
    }

    // A truncated run's last stored sample is not its final state, so the end-state checks don't apply.
    const final = samples.at(-1)
    if (final && !run.samples_truncated && run.end_reason !== 'in_progress') {
      if (Math.abs(final.cumulative_distance_m - run.total_distance_m) > DISTANCE_TOLERANCE_M) {
        fail(`final sample distance ${final.cumulative_distance_m} != total_distance_m ${run.total_distance_m}`)
      }
      if (run.end_reason === 'arrived') {
        const goal = cellToWorld(
          { cols: run.grid_width, rows: run.grid_height, cellSize: run.cell_size_m },
          { col: run.goal_col, row: run.goal_row },
        )
        if (Math.hypot(final.position_x - goal.x, final.position_z - goal.z) > GOAL_TOLERANCE_M) {
          fail('arrived run does not end on the goal cell center')
        }
      }
    }
  }
  return issues
}
