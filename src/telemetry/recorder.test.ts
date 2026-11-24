import { describe, expect, it } from 'vitest'
import { createGridMap } from '../map/gridMap'
import type { Pose } from '../simulation/motion'
import type { DriveStatus } from '../simulation/types'
import { createDriveRecorder, type FrameInput, type RunStartInput } from './recorder'

const SPEC = { cols: 4, rows: 4, cellSize: 0.5 }
const MAP = createGridMap(SPEC, [{ col: 2, row: 1 }])
const POSE: Pose = { x: -0.75, z: -0.75, heading: 0 }

function startInput(overrides: Partial<RunStartInput> = {}): RunStartInput {
  return {
    map: MAP,
    start: { col: 0, row: 0 },
    startPose: POSE,
    goal: { col: 3, row: 3 },
    plannedPathLengthM: 2,
    startedAt: null,
    ...overrides,
  }
}

/** Frame where the robot has driven `distance` meters at elapsed time `travel`. */
function frame(dt: number, distance = 0, status: DriveStatus = 'moving', travel = 0): FrameInput {
  return { dt, pose: POSE, cumulativeDistanceM: distance, travelTimeS: travel, currentWaypoint: 1, status }
}

function endFrame(distance = 0, status: DriveStatus = 'arrived'): Omit<FrameInput, 'dt'> {
  return { pose: POSE, cumulativeDistanceM: distance, travelTimeS: 0, currentWaypoint: null, status }
}

describe('createDriveRecorder', () => {
  it('records a first sample at clock 0 and numbers run ids from 1', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'manual-s' })
    expect(recorder.activeRunId).toBeNull()
    expect(recorder.startRun(startInput({ startedAt: '2026-11-24T00:00:00.000Z' }))).toBe('manual-s-1')
    const { runs, samples } = recorder.snapshot()
    expect(samples).toEqual([
      {
        run_id: 'manual-s-1',
        elapsed_time_ms: 0,
        position_x: POSE.x,
        position_z: POSE.z,
        heading_rad: 0,
        linear_speed_mps: 0,
        cumulative_distance_m: 0,
        current_waypoint: 0,
        replan_count: 0,
        robot_status: 'moving',
      },
    ])
    expect(runs[0]).toMatchObject({ experiment_id: null, obstacle_count: 1, started_at: '2026-11-24T00:00:00.000Z' })
    recorder.endRun('cancelled', endFrame(0, 'idle'))
    expect(recorder.startRun(startInput())).toBe('manual-s-2')
  })

  it('starts an unreachable run with status unreachable and no waypoint', () => {
    const recorder = createDriveRecorder({ source: 'auto', runIdPrefix: 'a' })
    recorder.startRun(startInput({ plannedPathLengthM: null }))
    expect(recorder.snapshot().samples[0]).toMatchObject({ robot_status: 'unreachable', current_waypoint: null })
  })

  it('samples six 1/60 s steps exactly at the 100 ms boundary', () => {
    const recorder = createDriveRecorder({ source: 'auto', runIdPrefix: 'a' })
    recorder.startRun(startInput())
    for (let i = 0; i < 5; i++) recorder.recordFrame(frame(1 / 60))
    expect(recorder.snapshot().samples).toHaveLength(1)
    recorder.recordFrame(frame(1 / 60))
    expect(recorder.snapshot().samples).toHaveLength(2)
    for (let i = 0; i < 6; i++) recorder.recordFrame(frame(1 / 60))
    const samples = recorder.snapshot().samples
    expect(samples).toHaveLength(3)
    expect(samples[1].elapsed_time_ms).toBeCloseTo(100, 9)
    expect(samples[2].elapsed_time_ms).toBeCloseTo(200, 9)
  })

  it('takes one sample per boundary crossing with uneven dt, without catch-up duplicates', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'm' })
    recorder.startRun(startInput())
    // Clock: 0.07, 0.13 (cross 100), 0.16, 0.45 (cross 200..400 in one frame), 0.46, 0.52 (cross 500)
    const dts = [0.07, 0.06, 0.03, 0.29, 0.01, 0.06]
    let distance = 0
    for (const dt of dts) {
      distance += dt
      recorder.recordFrame(frame(dt, distance))
    }
    const times = recorder.snapshot().samples.map((s) => s.elapsed_time_ms)
    expect(times).toHaveLength(4)
    expect(times[0]).toBe(0)
    expect(times[1]).toBeCloseTo(130, 9)
    expect(times[2]).toBeCloseTo(450, 9)
    expect(times[3]).toBeCloseTo(520, 9)
  })

  it('computes linear speed from distance and time between samples', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'm' })
    recorder.startRun(startInput())
    recorder.recordFrame(frame(0.05, 0.04))
    recorder.recordFrame(frame(0.05, 0.08))
    recorder.recordFrame(frame(0.1, 0.18))
    const speeds = recorder.snapshot().samples.map((s) => s.linear_speed_mps)
    expect(speeds[0]).toBe(0)
    expect(speeds[1]).toBeCloseTo(0.8, 12)
    expect(speeds[2]).toBeCloseTo(1.0, 12)
  })

  it('accumulates paused time only for paused frames and keeps elapsed time', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'm' })
    recorder.startRun(startInput())
    recorder.recordFrame(frame(0.1, 0.1, 'moving', 0.1))
    recorder.recordFrame(frame(0.25, 0.1, 'paused', 0.1))
    recorder.recordFrame(frame(0.05, 0.15, 'moving', 0.15))
    recorder.endRun('arrived', { ...endFrame(0.15), travelTimeS: 0.15 })
    const run = recorder.snapshot().runs[0]
    expect(run.paused_time_s).toBeCloseTo(0.25, 12)
    expect(run.elapsed_time_s).toBeCloseTo(0.4, 12)
    expect(run.travel_time_s).toBeCloseTo(0.15, 12)
    expect(run.arrival_success).toBe(true)
    expect(run.final_status).toBe('arrived')
  })

  it('counts replans and keeps the last plan length', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'm' })
    recorder.recordReplan(5) // no active run: ignored
    recorder.startRun(startInput({ plannedPathLengthM: 2 }))
    recorder.recordReplan(3)
    recorder.recordFrame(frame(0.1))
    recorder.recordReplan(null)
    recorder.recordFrame(frame(0.1))
    recorder.endRun('cancelled', endFrame(0, 'unreachable'))
    const { runs, samples } = recorder.snapshot()
    expect(runs[0]).toMatchObject({
      replan_count: 2,
      planned_path_length_m: 2,
      last_planned_path_length_m: null,
      end_reason: 'cancelled',
      arrival_success: false,
    })
    expect(samples.map((s) => s.replan_count)).toEqual([0, 1, 2])
  })

  it('snapshots an active run as in_progress without ending it', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'm' })
    recorder.startRun(startInput())
    recorder.recordFrame(frame(0.1, 0.1, 'moving', 0.1))
    const snap = recorder.snapshot()
    expect(snap.runs).toHaveLength(1)
    expect(snap.runs[0]).toMatchObject({ end_reason: 'in_progress', total_distance_m: 0.1, sample_count: 2 })
    expect(recorder.activeRunId).toBe('m-1')

    recorder.recordFrame(frame(0.1, 0.2, 'moving', 0.2))
    recorder.endRun('arrived', { ...endFrame(0.2), travelTimeS: 0.2 })
    const done = recorder.snapshot()
    expect(done.runs).toHaveLength(1)
    expect(done.runs[0].end_reason).toBe('arrived')
    // The earlier snapshot is a copy and was not mutated.
    expect(snap.runs[0].end_reason).toBe('in_progress')
    expect(snap.samples).toHaveLength(2)
  })

  it('does not duplicate the final sample when one was just taken at the same clock', () => {
    const recorder = createDriveRecorder({ source: 'auto', runIdPrefix: 'a' })
    recorder.startRun(startInput())
    recorder.recordFrame(frame(0.1, 0.1))
    recorder.endRun('arrived', endFrame(0.1))
    const { runs, samples } = recorder.snapshot()
    expect(samples).toHaveLength(2)
    expect(samples[1]).toMatchObject({ robot_status: 'arrived', current_waypoint: null, cumulative_distance_m: 0.1 })
    expect(samples[1].linear_speed_mps).toBeCloseTo(1, 12)
    expect(runs[0].sample_count).toBe(2)
  })

  it('adds a final sample between boundaries', () => {
    const recorder = createDriveRecorder({ source: 'auto', runIdPrefix: 'a' })
    recorder.startRun(startInput())
    recorder.recordFrame(frame(0.03, 0.03))
    recorder.endRun('timeout', endFrame(0.03, 'moving'))
    const { samples } = recorder.snapshot()
    expect(samples).toHaveLength(2)
    expect(samples[1].elapsed_time_ms).toBeCloseTo(30, 9)
    expect(samples[1].robot_status).toBe('moving')
  })

  it('stops storing samples at the session cap and flags the run', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'm', maxSamples: 3 })
    recorder.startRun(startInput())
    recorder.recordFrame(frame(0.1, 0.1))
    recorder.endRun('cancelled', endFrame(0.1, 'idle'))
    recorder.startRun(startInput())
    for (let i = 1; i <= 5; i++) recorder.recordFrame(frame(0.1, 0.1 * i))
    recorder.endRun('arrived', endFrame(0.5))
    const { runs, samples } = recorder.snapshot()
    expect(samples).toHaveLength(3)
    expect(runs[0]).toMatchObject({ sample_count: 2, samples_truncated: false })
    expect(runs[1]).toMatchObject({ sample_count: 1, samples_truncated: true, total_distance_m: 0.5 })
  })

  it('throws when starting a run while one is active', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'm' })
    recorder.startRun(startInput())
    expect(() => recorder.startRun(startInput())).toThrow(/still active/)
  })

  it('ignores frames and endRun without an active run', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'm' })
    recorder.recordFrame(frame(0.1))
    recorder.endRun('cancelled', endFrame())
    expect(recorder.snapshot()).toEqual({ runs: [], samples: [] })
  })

  it('rejects negative or non-finite input instead of recording it', () => {
    const recorder = createDriveRecorder({ source: 'manual', runIdPrefix: 'm' })
    recorder.startRun(startInput())
    expect(() => recorder.recordFrame(frame(-0.1))).toThrow(RangeError)
    expect(() => recorder.recordFrame(frame(0.1, Number.NaN))).toThrow(RangeError)
    expect(() => recorder.endRun('in_progress', endFrame())).toThrow()
  })

  it('stores error_message only for error runs', () => {
    const recorder = createDriveRecorder({ source: 'auto', runIdPrefix: 'a' })
    recorder.startRun(startInput())
    recorder.endRun('timeout', endFrame(0, 'moving'), 'ignored')
    recorder.startRun(startInput())
    recorder.endRun('error', endFrame(0, 'moving'), 'boom')
    const { runs } = recorder.snapshot()
    expect(runs.map((r) => r.error_message)).toEqual([null, 'boom'])
  })
})
