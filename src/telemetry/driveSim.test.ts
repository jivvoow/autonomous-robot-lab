import { describe, expect, it } from 'vitest'
import { cellToWorld, type GridCell } from '../map/coordinates'
import { createGridMap } from '../map/gridMap'
import { ROBOT_LIMITS } from '../simulation/motion'
import { simulateDrive } from './driveSim'
import { buildDataset, datasetToJson } from './export'
import type { DatasetEnvironment } from './schema'
import { validateDataset } from './validate'

const SPEC = { cols: 10, rows: 10, cellSize: 0.5 }
const OPEN = createGridMap(SPEC)
const ENV: DatasetEnvironment = { app_version: 'test', git_commit: null, node_version: null, os: null, user_agent: null }

function wall(): GridCell[] {
  // Vertical wall at col 5, rows 0..7: the robot must go around its bottom end.
  return Array.from({ length: 8 }, (_, row) => ({ col: 5, row }))
}

function expectValid(snapshot: ReturnType<typeof simulateDrive>) {
  expect(validateDataset(buildDataset(snapshot, ENV, '2026-01-01T00:00:00.000Z'))).toEqual([])
}

describe('simulateDrive', () => {
  it('arrives on an open map, driving about the planned length', () => {
    const snapshot = simulateDrive({ map: OPEN, start: { col: 1, row: 1 }, goal: { col: 8, row: 4 }, runIdPrefix: 'auto-x' })
    expect(snapshot.runs).toHaveLength(1)
    const run = snapshot.runs[0]
    expect(run).toMatchObject({
      run_id: 'auto-x-1',
      source: 'auto',
      end_reason: 'arrived',
      final_status: 'arrived',
      arrival_success: true,
      paused_time_s: 0,
      started_at: null,
      replan_count: 0,
      error_message: null,
    })
    const planned = run.planned_path_length_m as number
    expect(planned).toBeCloseTo((4 + 3 * Math.SQRT2) * 0.5, 9)
    expect(run.last_planned_path_length_m).toBe(planned)
    expect(run.total_distance_m).toBeGreaterThanOrEqual(planned - 1e-9)
    expect(run.total_distance_m).toBeLessThanOrEqual(planned * 1.03)
    expect(run.travel_time_s).toBeLessThanOrEqual(run.elapsed_time_s + 1e-9)
    expect(run.travel_time_s).toBeGreaterThanOrEqual(planned / ROBOT_LIMITS.maxSpeed)

    const last = snapshot.samples.at(-1)!
    const goal = cellToWorld(SPEC, { col: 8, row: 4 })
    expect(last.position_x).toBeCloseTo(goal.x, 9)
    expect(last.position_z).toBeCloseTo(goal.z, 9)
    expect(last.cumulative_distance_m).toBe(run.total_distance_m)
    expect(last.robot_status).toBe('arrived')
    expectValid(snapshot)
  })

  it('samples at ~10 Hz with monotonic time and distance', () => {
    const { runs, samples } = simulateDrive({ map: OPEN, start: { col: 0, row: 0 }, goal: { col: 9, row: 9 }, runIdPrefix: 'a' })
    expect(samples[0].elapsed_time_ms).toBe(0)
    for (let i = 1; i < samples.length - 1; i++) {
      // Each in-between sample is taken on the first 1/60 s step at or after a 100 ms boundary.
      expect(samples[i].elapsed_time_ms).toBeCloseTo(i * 100, 6)
    }
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i].elapsed_time_ms).toBeGreaterThan(samples[i - 1].elapsed_time_ms)
      expect(samples[i].cumulative_distance_m).toBeGreaterThanOrEqual(samples[i - 1].cumulative_distance_m)
      expect(samples[i].linear_speed_mps).toBeLessThanOrEqual(ROBOT_LIMITS.maxSpeed + 1e-9)
    }
    expect(runs[0].sample_count).toBe(samples.length)
  })

  it('detours around a wall', () => {
    const map = createGridMap(SPEC, wall())
    const snapshot = simulateDrive({ map, start: { col: 2, row: 2 }, goal: { col: 8, row: 2 }, runIdPrefix: 'a' })
    const run = snapshot.runs[0]
    expect(run.end_reason).toBe('arrived')
    expect(run.obstacle_count).toBe(8)
    // Straight-line distance is 3 m; the wall forces a longer route.
    expect(run.planned_path_length_m as number).toBeGreaterThan(5)
    expect(run.total_distance_m).toBeGreaterThanOrEqual((run.planned_path_length_m as number) - 1e-9)
    // The robot never stands inside the wall column while passing it.
    for (const s of snapshot.samples) {
      const insideWallCol = s.position_x > 0 && s.position_x < 0.5
      if (insideWallCol) expect(s.position_z).toBeGreaterThan(1.5)
    }
    expectValid(snapshot)
  })

  it('ends with no_path (not error) when the goal is enclosed', () => {
    const ring: GridCell[] = [
      { col: 6, row: 6 }, { col: 7, row: 6 }, { col: 8, row: 6 },
      { col: 6, row: 7 }, { col: 8, row: 7 },
      { col: 6, row: 8 }, { col: 7, row: 8 }, { col: 8, row: 8 },
    ]
    const snapshot = simulateDrive({ map: createGridMap(SPEC, ring), start: { col: 1, row: 1 }, goal: { col: 7, row: 7 }, runIdPrefix: 'a' })
    expect(snapshot.runs[0]).toMatchObject({
      end_reason: 'no_path',
      final_status: 'unreachable',
      planned_path_length_m: null,
      last_planned_path_length_m: null,
      arrival_success: false,
      total_distance_m: 0,
      elapsed_time_s: 0,
      error_message: null,
      sample_count: 1,
    })
    expect(snapshot.samples[0]).toMatchObject({ robot_status: 'unreachable', current_waypoint: null })
    expectValid(snapshot)
  })

  it('arrives immediately when start equals goal', () => {
    const snapshot = simulateDrive({ map: OPEN, start: { col: 3, row: 3 }, goal: { col: 3, row: 3 }, runIdPrefix: 'a' })
    expect(snapshot.runs[0]).toMatchObject({
      end_reason: 'arrived',
      planned_path_length_m: 0,
      total_distance_m: 0,
      travel_time_s: 0,
    })
    expectValid(snapshot)
  })

  it('is deterministic: the same input produces identical JSON', () => {
    const map = createGridMap(SPEC, wall())
    const input = { map, start: { col: 0, row: 9 }, goal: { col: 9, row: 0 }, runIdPrefix: 'auto-e1', experimentId: 'e1' }
    const a = datasetToJson(buildDataset(simulateDrive(input), ENV, 'fixed'))
    const b = datasetToJson(buildDataset(simulateDrive(input), ENV, 'fixed'))
    expect(a).toBe(b)
    expect(JSON.parse(a).runs[0].experiment_id).toBe('e1')
  })

  it('times out when the simulation-time budget is used up', () => {
    const snapshot = simulateDrive({ map: OPEN, start: { col: 0, row: 0 }, goal: { col: 9, row: 9 }, runIdPrefix: 'a', maxSimTimeS: 0.5 })
    const run = snapshot.runs[0]
    expect(run).toMatchObject({ end_reason: 'timeout', final_status: 'moving', arrival_success: false })
    expect(run.elapsed_time_s).toBeCloseTo(0.5, 9)
    expect(run.total_distance_m).toBeGreaterThan(0)
    expect(snapshot.samples.at(-1)!.cumulative_distance_m).toBe(run.total_distance_m)
    expectValid(snapshot)
  })

  it('records an out-of-bounds goal as an error run with its message', () => {
    const snapshot = simulateDrive({ map: OPEN, start: { col: 1, row: 1 }, goal: { col: 50, row: 1 }, runIdPrefix: 'a' })
    expect(snapshot.runs).toHaveLength(1)
    const run = snapshot.runs[0]
    expect(run.end_reason).toBe('error')
    expect(run.error_message).toMatch(/outside the 10x10 grid/)
    expect(run.arrival_success).toBe(false)
    expectValid(snapshot)
  })

  it('records an invalid time step as an error run', () => {
    const snapshot = simulateDrive({ map: OPEN, start: { col: 1, row: 1 }, goal: { col: 2, row: 1 }, runIdPrefix: 'a', dt: 0 })
    expect(snapshot.runs[0]).toMatchObject({ end_reason: 'error' })
    expect(snapshot.runs[0].error_message).toMatch(/dt/)
  })
})
