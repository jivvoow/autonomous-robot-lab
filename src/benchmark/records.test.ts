import { describe, expect, it } from 'vitest'
import committedDrives from '../../data/benchmarks/bench-full-s20261124/drives.csv?raw'
import committedMaps from '../../data/benchmarks/bench-full-s20261124/maps.csv?raw'
import committedPlanning from '../../data/benchmarks/bench-full-s20261124/planning.csv?raw'
import { runsToCsv } from '../telemetry/export'
import { mapsToCsv, planningToCsv, timingsToCsv } from './export'
import { CsvFormatError, parseDrivesCsv, parseMapsCsv, parsePlanningCsv, parseTimingsCsv } from './records'
import { runBenchmark } from './runner'
import type { BenchmarkConfig } from './schema'

function counterClock() {
  let t = 0
  return () => (t += 0.37)
}

// Includes a failed map (density 1), a rejected configuration (w < 1 → error rows), unreachable
// maps and drives, so every nullable column is exercised.
const CONFIG: BenchmarkConfig = {
  experiment_id: 'records, "quoted"',
  base_seed: 7,
  grid_sizes: [6, 10],
  cell_size_m: 0.5,
  obstacle_densities: [0.1, 0.45, 1],
  maps_per_condition: 2,
  algorithms: [{ algorithm: 'astar' }, { algorithm: 'dijkstra' }, { algorithm: 'weighted-astar', weight: 0.5 }],
  warmup_searches: 0,
  timing_repeats: 2,
  min_batch_ms: 1,
  max_batch_iterations: 5,
  run_drives: true,
}

const result = runBenchmark(CONFIG, { now: counterClock() })
const drives = result.drives.map(({ map: _map, ...run }) => run)

describe('benchmark record readers', () => {
  it('fixture covers failed maps, error rows and unreachable maps', () => {
    expect(result.maps.some((m) => m.generation_status === 'failed')).toBe(true)
    expect(result.planning.some((r) => r.termination_reason === 'error')).toBe(true)
    expect(result.maps.some((m) => m.reachable === false) || result.drives.some((d) => !d.arrival_success)).toBe(true)
  })

  it('records → CSV → records is the identity', () => {
    expect(parseMapsCsv(mapsToCsv(result.maps))).toEqual(result.maps)
    expect(parsePlanningCsv(planningToCsv(result.planning))).toEqual(result.planning)
    expect(parseTimingsCsv(timingsToCsv(result.timings))).toEqual(result.timings)
    expect(parseDrivesCsv(runsToCsv(drives))).toEqual(drives)
  })

  it('committed CSV → records → CSV reproduces the files byte for byte', () => {
    expect(mapsToCsv(parseMapsCsv(committedMaps))).toBe(committedMaps)
    expect(planningToCsv(parsePlanningCsv(committedPlanning))).toBe(committedPlanning)
    expect(runsToCsv(parseDrivesCsv(committedDrives))).toBe(committedDrives)
  })

  it('reads empty fields as null and keeps an empty required string', () => {
    const failed = parseMapsCsv(mapsToCsv(result.maps)).find((m) => m.generation_status === 'failed')
    expect(failed).toBeDefined()
    expect(failed?.map_id).toBe('')
    expect(failed?.reachable).toBeNull()
    expect(failed?.obstacle_count).toBeNull()
  })

  it('accepts an empty table and CRLF line ends', () => {
    expect(parseTimingsCsv(timingsToCsv([]))).toEqual([])
    const csv = timingsToCsv(result.timings).replaceAll('\n', '\r\n')
    expect(parseTimingsCsv(csv)).toEqual(result.timings)
  })

  describe('rejects malformed input instead of coercing it', () => {
    const header = 'experiment_id,map_id,random_seed,algorithm_key,repeat_index,iterations,time_ms_per_search'
    const row = (fields: string) => `${header}\n${fields}\n`
    const cases: [string, string][] = [
      ['missing header', ''],
      ['wrong header order', 'map_id,experiment_id,random_seed,algorithm_key,repeat_index,iterations,time_ms_per_search\n'],
      ['missing column', 'experiment_id,map_id,random_seed,algorithm_key,repeat_index,iterations\n'],
      ['too few fields', row('e,abcd0123,1,astar,0,1')],
      ['too many fields', row('e,abcd0123,1,astar,0,1,0.5,9')],
      ['empty non-nullable number', row('e,abcd0123,1,astar,0,1,')],
      ['garbage number', row('e,abcd0123,1,astar,0,1,abc')],
      ['number with trailing junk', row('e,abcd0123,1,astar,0,1,0.5ms')],
      ['NaN', row('e,abcd0123,1,astar,0,1,NaN')],
      ['Infinity', row('e,abcd0123,1,astar,0,1,Infinity')],
      ['hex number', row('e,abcd0123,1,astar,0x1,1,0.5')],
      ['whitespace-padded number', row('e,abcd0123,1,astar, 0,1,0.5')],
      ['non-integer in integer column', row('e,abcd0123,1,astar,0.5,1,0.5')],
      ['blank line inside the table', `${header}\ne,abcd0123,1,astar,0,1,0.5\n\ne,abcd0123,1,astar,1,1,0.5\n`],
      ['unterminated quote', row('"e,abcd0123,1,astar,0,1,0.5')],
    ]
    it.each(cases)('%s', (_name, csv) => {
      expect(() => parseTimingsCsv(csv)).toThrow(CsvFormatError)
    })

    it('bad boolean, bad enum, empty non-nullable boolean', () => {
      // Written through the real writers with a wrong value in one field (the writers don't check types).
      const withMap = (patch: Record<string, unknown>) => mapsToCsv(result.maps.map((m, i) => (i === 0 ? ({ ...m, ...patch } as never) : m)))
      expect(() => parseMapsCsv(withMap({ reachable: 'yes' }))).toThrow(/reachable: "yes" is not true\/false/)
      expect(() => parseMapsCsv(withMap({ reachable: 'TRUE' }))).toThrow(CsvFormatError)
      expect(() => parseMapsCsv(withMap({ generation_status: 'done' }))).toThrow(/generation_status: "done" is not one of/)
      const withPlanning = (patch: Record<string, unknown>) =>
        planningToCsv(result.planning.map((r, i) => (i === 0 ? ({ ...r, ...patch } as never) : r)))
      expect(() => parsePlanningCsv(withPlanning({ termination_reason: 'exploded' }))).toThrow(/termination_reason/)
      expect(() => parsePlanningCsv(withPlanning({ path_found: null }))).toThrow(/path_found: empty value/)
      expect(() => parsePlanningCsv(withPlanning({ algorithm: 'bfs' }))).toThrow(/algorithm: "bfs"/)
    })

    it('reports file, line and column', () => {
      expect(() => parseTimingsCsv(row('e,abcd0123,1,astar,0,1,x'))).toThrow('timings.csv line 2, column time_ms_per_search')
    })
  })
})
