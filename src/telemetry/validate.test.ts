import { describe, expect, it } from 'vitest'
import { createGridMap } from '../map/gridMap'
import { simulateDrive } from './driveSim'
import { buildDataset } from './export'
import type { RecordedRun } from './recorder'
import type { DatasetEnvironment, DriveDataset, DriveSample } from './schema'
import { validateDataset } from './validate'

const SPEC = { cols: 10, rows: 10, cellSize: 0.5 }
const ENV: DatasetEnvironment = { app_version: 'test', git_commit: null, node_version: null, os: null, user_agent: null }

/** Three auto runs: arrived (with a detour), no_path and timeout. */
function dataset(): DriveDataset {
  const map = createGridMap(SPEC, [{ col: 4, row: 2 }, { col: 4, row: 3 }, { col: 4, row: 4 }])
  const enclosed = createGridMap(SPEC, [{ col: 8, row: 0 }, { col: 8, row: 1 }, { col: 9, row: 1 }])
  const parts = [
    simulateDrive({ map, start: { col: 1, row: 3 }, goal: { col: 7, row: 3 }, runIdPrefix: 'auto-a' }),
    simulateDrive({ map: enclosed, start: { col: 0, row: 0 }, goal: { col: 9, row: 0 }, runIdPrefix: 'auto-b' }),
    simulateDrive({ map, start: { col: 0, row: 0 }, goal: { col: 9, row: 9 }, runIdPrefix: 'auto-c', maxSimTimeS: 1 }),
  ]
  return buildDataset(
    { runs: parts.flatMap((p) => p.runs), samples: parts.flatMap((p) => p.samples) },
    ENV,
    '2026-01-01T00:00:00.000Z',
  )
}

function withRun(d: DriveDataset, index: number, patch: Partial<RecordedRun>): DriveDataset {
  return { ...d, runs: d.runs.map((r, i) => (i === index ? { ...r, ...patch } : r)) }
}

/** Patches the `n`-th sample (negative counts from the end) of the run at `runIndex`. */
function withSample(d: DriveDataset, runIndex: number, n: number, patch: Partial<DriveSample>): DriveDataset {
  const runId = d.runs[runIndex].run_id
  const indices = d.samples.flatMap((s, i) => (s.run_id === runId ? [i] : []))
  const target = indices.at(n)
  return { ...d, samples: d.samples.map((s, i) => (i === target ? { ...s, ...patch } : s)) }
}

function messages(d: DriveDataset): string[] {
  return validateDataset(d).map((issue) => issue.message)
}

describe('validateDataset', () => {
  it('accepts a simulated dataset', () => {
    const d = dataset()
    expect(d.runs.map((r) => r.end_reason)).toEqual(['arrived', 'no_path', 'timeout'])
    expect(validateDataset(d)).toEqual([])
  })

  it('detects a schema version mismatch', () => {
    expect(validateDataset({ ...dataset(), schema_version: '0.9.0' })).toEqual([
      { run_id: null, message: expect.stringMatching(/schema_version/) },
    ])
  })

  it('detects duplicate run ids and orphan samples', () => {
    const d = dataset()
    expect(messages({ ...d, runs: [...d.runs, d.runs[0]] })).toContain('duplicate run_id')
    const orphan = { ...d.samples[0], run_id: 'ghost' }
    expect(validateDataset({ ...d, samples: [...d.samples, orphan] })).toContainEqual({
      run_id: 'ghost',
      message: 'sample references an unknown run_id',
    })
  })

  it('detects a wrong sample_count', () => {
    const d = dataset()
    expect(messages(withRun(d, 0, { sample_count: d.runs[0].sample_count + 1 })).join()).toMatch(/sample_count/)
  })

  it('detects out-of-order time, decreasing distance and decreasing replan count', () => {
    const d = dataset()
    expect(messages(withSample(d, 0, 3, { elapsed_time_ms: 1 })).join()).toMatch(/elapsed_time_ms decreases/)
    expect(messages(withSample(d, 0, 10, { cumulative_distance_m: 0 })).join()).toMatch(/cumulative_distance_m decreases/)
    const replans = withSample(withRun(d, 0, { replan_count: 1 }), 0, 2, { replan_count: 1 })
    expect(messages(replans).join()).toMatch(/replan_count decreases/)
  })

  it('detects positions outside the grid and speeds above the robot limit', () => {
    const d = dataset()
    expect(messages(withSample(d, 0, 2, { position_x: 2.6 })).join()).toMatch(/outside the grid/)
    expect(messages(withSample(d, 0, 2, { linear_speed_mps: 1.5 })).join()).toMatch(/exceeds max speed/)
  })

  it('detects arrival flag inconsistencies and arrivals off the goal', () => {
    const d = dataset()
    expect(messages(withRun(d, 2, { arrival_success: true })).join()).toMatch(/arrival_success/)
    expect(messages(withRun(d, 0, { goal_col: 6 })).join()).toMatch(/goal cell center/)
  })

  it('detects a final sample that disagrees with total_distance_m', () => {
    const d = dataset()
    expect(messages(withRun(d, 0, { total_distance_m: d.runs[0].total_distance_m + 0.01 })).join()).toMatch(
      /total_distance_m/,
    )
  })

  it('detects impossible time accounting', () => {
    const d = dataset()
    const { elapsed_time_s } = d.runs[0]
    expect(messages(withRun(d, 0, { travel_time_s: elapsed_time_s + 1 })).join()).toMatch(/travel_time_s exceeds/)
    expect(messages(withRun(d, 0, { paused_time_s: elapsed_time_s + 1 })).join()).toMatch(/paused_time_s exceeds/)
  })

  it('enforces auto-run rules', () => {
    const d = dataset()
    expect(messages(withRun(d, 0, { paused_time_s: 0.01 })).join()).toMatch(/non-zero paused_time_s/)
    expect(messages(withRun(d, 0, { started_at: '2026-01-01T00:00:00Z' })).join()).toMatch(/started_at/)
    expect(messages(withRun(d, 1, { planned_path_length_m: 1 })).join()).toMatch(/no_path run/)
  })

  it('requires error_message exactly for error runs', () => {
    const d = dataset()
    expect(messages(withRun(d, 0, { error_message: 'x' })).join()).toMatch(/error_message/)
    expect(messages(withRun(d, 2, { end_reason: 'error' })).join()).toMatch(/error_message/)
  })

  it('detects map_id and obstacle_count mismatches', () => {
    const d = dataset()
    expect(messages(withRun(d, 0, { map_id: '00000000' })).join()).toMatch(/map_id/)
    expect(messages(withRun(d, 0, { obstacle_count: 99 })).join()).toMatch(/obstacle_count/)
  })
})
