import { describe, expect, it } from 'vitest'
import { experimentToJson, MAP_RECORD_COLUMNS, mapsToCsv, parseCsv, PLANNING_RECORD_COLUMNS, planningToCsv, TIMING_SAMPLE_COLUMNS, timingsToCsv } from './export'
import { runBenchmark } from './runner'
import { BENCHMARK_SCHEMA_VERSION, MAP_GENERATOR_VERSION, type BenchmarkConfig, type ExperimentRecord, type PlanningRecord } from './schema'

const CONFIG: BenchmarkConfig = {
  experiment_id: 'exp, "quoted"',
  base_seed: 3,
  grid_sizes: [1, 8],
  cell_size_m: 0.5,
  obstacle_densities: [0.2],
  maps_per_condition: 2,
  algorithms: [{ algorithm: 'astar' }, { algorithm: 'weighted-astar', weight: 0.5 }],
  warmup_searches: 0,
  timing_repeats: 2,
  min_batch_ms: 1,
  max_batch_iterations: 10,
  run_drives: false,
}

function counterClock() {
  let t = 0
  return () => t++
}

const result = runBenchmark(CONFIG, { now: counterClock() })

describe('column constants', () => {
  it('list every record field exactly once, in the order the runner builds them', () => {
    const okMap = result.maps.find((m) => m.generation_status === 'ok')
    expect(Object.keys(okMap as object)).toEqual(MAP_RECORD_COLUMNS)
    expect(Object.keys(result.maps.find((m) => m.generation_status === 'failed') as object)).toEqual(MAP_RECORD_COLUMNS)
    expect(Object.keys(result.planning[0])).toEqual(PLANNING_RECORD_COLUMNS)
    expect(Object.keys(result.timings[0])).toEqual(TIMING_SAMPLE_COLUMNS)
  })
})

describe('CSV writers', () => {
  it('write a header in column order and one row per record', () => {
    for (const [csv, columns, rows] of [
      [mapsToCsv(result.maps), MAP_RECORD_COLUMNS, result.maps.length],
      [planningToCsv(result.planning), PLANNING_RECORD_COLUMNS, result.planning.length],
      [timingsToCsv(result.timings), TIMING_SAMPLE_COLUMNS, result.timings.length],
    ] as const) {
      const parsed = parseCsv(csv)
      expect(parsed[0]).toEqual(columns)
      expect(parsed).toHaveLength(rows + 1)
      for (const row of parsed) expect(row).toHaveLength(columns.length)
      expect(csv.endsWith('\n')).toBe(true)
    }
  })

  it('quotes and escapes strings, writes null as empty and numbers unrounded', () => {
    const csv = planningToCsv(result.planning)
    // experiment_id with a comma and quotes, algorithm_parameters JSON with quotes and commas.
    expect(csv).toContain('"exp, ""quoted"""')
    expect(csv).toContain('"{""algorithm"":""weighted-astar"",""weight"":0.5}"')
    const parsed = parseCsv(csv)
    const header = parsed[0]
    const errorRow = parsed.find((row) => row[header.indexOf('termination_reason')] === 'error') as string[]
    expect(errorRow[header.indexOf('path_cost')]).toBe('')
    expect(errorRow[header.indexOf('heuristic_weight')]).toBe('')
    expect(errorRow[header.indexOf('path_found')]).toBe('false')
    expect(errorRow[header.indexOf('experiment_id')]).toBe('exp, "quoted"')
    expect(JSON.parse(errorRow[header.indexOf('algorithm_parameters')])).toEqual({ algorithm: 'weighted-astar', weight: 0.5 })
    const found = result.planning.find((r) => r.path_found) as PlanningRecord
    expect(planningToCsv([found])).toContain(`,${String(found.path_cost)},`)
  })

  it('writes failed maps with an empty map_id and their reason', () => {
    const parsed = parseCsv(mapsToCsv(result.maps))
    const header = parsed[0]
    const failed = parsed.filter((row) => row[header.indexOf('generation_status')] === 'failed')
    expect(failed).toHaveLength(2)
    expect(failed[0][header.indexOf('map_id')]).toBe('')
    expect(failed[0][header.indexOf('reachable')]).toBe('')
    expect(failed[0][header.indexOf('obstacle_count')]).toBe('')
    expect(failed[0][header.indexOf('actual_density')]).toBe('')
    expect(failed[0][header.indexOf('failure_reason')]).toMatch(/free cell/)
  })

  it('throws on non-finite numbers', () => {
    expect(() => timingsToCsv([{ ...result.timings[0], time_ms_per_search: Number.NaN }])).toThrow(/time_ms_per_search/)
  })
})

describe('experimentToJson', () => {
  const experiment: ExperimentRecord = {
    schema_version: BENCHMARK_SCHEMA_VERSION,
    map_generator_version: MAP_GENERATOR_VERSION,
    started_at: '2026-11-24T00:00:00.000Z',
    finished_at: '2026-11-24T00:01:00.000Z',
    config: CONFIG,
    environment: { app_version: '0.5.0', git_commit: null, git_dirty: null, node_version: null, os: null, cpu: null, user_agent: null, clock: 'fake' },
    counts: { maps: 4, maps_failed: 2, planning_results: 4, planning_errors: 2, timing_samples: 4, drives: 0 },
  }

  it('round-trips and refuses non-finite numbers', () => {
    expect(JSON.parse(experimentToJson(experiment))).toEqual(experiment)
    expect(() => experimentToJson({ ...experiment, config: { ...CONFIG, min_batch_ms: Infinity } })).toThrow(/min_batch_ms/)
  })
})

describe('parseCsv', () => {
  it('handles quotes, embedded newlines, CRLF, empty fields and a missing final newline', () => {
    expect(parseCsv('a,b\n1,"x,""y""\nz"\n')).toEqual([
      ['a', 'b'],
      ['1', 'x,"y"\nz'],
    ])
    expect(parseCsv('a,b\r\n,2')).toEqual([
      ['a', 'b'],
      ['', '2'],
    ])
    expect(parseCsv('a\n""')).toEqual([['a'], ['']])
    expect(parseCsv('')).toEqual([])
  })

  it('rejects malformed quoting', () => {
    expect(() => parseCsv('"abc')).toThrow(SyntaxError)
    expect(() => parseCsv('"a"b')).toThrow(SyntaxError)
    expect(() => parseCsv('a"b')).toThrow(SyntaxError)
  })
})
