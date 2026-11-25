import { describe, expect, it } from 'vitest'
import { createGridMap } from '../map/gridMap'
import { simulateDrive } from './driveSim'
import { buildDataset, datasetToJson, runsToCsv, samplesToCsv } from './export'
import {
  DRIVE_RUN_COLUMNS,
  DRIVE_SAMPLE_COLUMNS,
  SAMPLE_INTERVAL_MS,
  TELEMETRY_SCHEMA_VERSION,
  type DatasetEnvironment,
  type DriveRun,
  type DriveSample,
} from './schema'

const SPEC = { cols: 8, rows: 8, cellSize: 0.5 }
const ENV: DatasetEnvironment = { app_version: '0.5.0', git_commit: null, node_version: null, os: null, user_agent: 'UA, "quoted"' }

function sampleSnapshot() {
  return simulateDrive({ map: createGridMap(SPEC, [{ col: 3, row: 3 }]), start: { col: 1, row: 1 }, goal: { col: 6, row: 5 }, runIdPrefix: 'auto-t' })
}

function run(overrides: Partial<DriveRun> = {}): DriveRun {
  const { map: _map, ...base } = sampleSnapshot().runs[0]
  return { ...base, ...overrides }
}

describe('buildDataset / datasetToJson', () => {
  it('wraps the snapshot with schema metadata and round-trips through JSON', () => {
    const snapshot = sampleSnapshot()
    const dataset = buildDataset(snapshot, ENV, '2026-11-24T08:00:00.000Z')
    expect(dataset.schema_version).toBe(TELEMETRY_SCHEMA_VERSION)
    expect(dataset.sample_interval_ms).toBe(SAMPLE_INTERVAL_MS)
    const json = datasetToJson(dataset)
    expect(json).toContain(`\n  "schema_version": "${TELEMETRY_SCHEMA_VERSION}"`)
    expect(JSON.parse(json)).toEqual(dataset)
  })

  it('throws on non-finite numbers instead of writing null', () => {
    const snapshot = sampleSnapshot()
    snapshot.samples[1] = { ...snapshot.samples[1], linear_speed_mps: Number.NaN }
    expect(() => datasetToJson(buildDataset(snapshot, ENV, 'x'))).toThrow(/linear_speed_mps/)
  })
})

describe('runsToCsv', () => {
  it('writes the header in DRIVE_RUN_COLUMNS order and omits the map', () => {
    const snapshot = sampleSnapshot()
    const lines = runsToCsv(snapshot.runs).split('\n')
    expect(lines[0]).toBe(DRIVE_RUN_COLUMNS.join(','))
    expect(lines).toHaveLength(3) // header, one row, trailing empty string after the final LF
    expect(lines[2]).toBe('')
    expect(lines[1].split(',')).toHaveLength(DRIVE_RUN_COLUMNS.length)
    expect(lines[1]).not.toContain('obstacles')
  })

  it('formats null as empty, booleans as true/false and numbers without rounding', () => {
    const r = run({ experiment_id: null, started_at: null, error_message: null, total_distance_m: 0.1 + 0.2 })
    const row = runsToCsv([r]).split('\n')[1].split(',')
    const field = (name: keyof DriveRun) => row[DRIVE_RUN_COLUMNS.indexOf(name)]
    expect(field('experiment_id')).toBe('')
    expect(field('arrival_success')).toBe('true')
    expect(field('samples_truncated')).toBe('false')
    expect(field('total_distance_m')).toBe('0.30000000000000004')
  })

  it('quotes fields with commas, quotes or newlines and doubles inner quotes', () => {
    const r = run({ end_reason: 'error', arrival_success: false, error_message: 'bad "goal", line\nbreak' })
    const csv = runsToCsv([r])
    expect(csv.endsWith(',"bad ""goal"", line\nbreak"\n')).toBe(true)
  })

  it('throws on non-finite numbers', () => {
    expect(() => runsToCsv([run({ total_distance_m: Number.POSITIVE_INFINITY })])).toThrow(/total_distance_m/)
  })
})

describe('samplesToCsv', () => {
  it('writes one row per sample in DRIVE_SAMPLE_COLUMNS order', () => {
    const { samples } = sampleSnapshot()
    const lines = samplesToCsv(samples).trimEnd().split('\n')
    expect(lines[0]).toBe(DRIVE_SAMPLE_COLUMNS.join(','))
    expect(lines).toHaveLength(samples.length + 1)
    const first = lines[1].split(',')
    expect(first[0]).toBe('auto-t-1')
    expect(first[DRIVE_SAMPLE_COLUMNS.indexOf('elapsed_time_ms')]).toBe('0')
    // The final sample has no waypoint left: null → empty field.
    const last = lines.at(-1)!.split(',')
    expect(last[DRIVE_SAMPLE_COLUMNS.indexOf('current_waypoint')]).toBe('')
    expect(last[DRIVE_SAMPLE_COLUMNS.indexOf('robot_status')]).toBe('arrived')
  })

  it('writes only the header for no samples', () => {
    expect(samplesToCsv([] as DriveSample[])).toBe(DRIVE_SAMPLE_COLUMNS.join(',') + '\n')
  })
})
