import { toCsv, toStrictJson } from '../telemetry/export'
import type { ExperimentRecord, MapRecord, PlanningRecord, TimingSample } from './schema'

/*
 * Benchmark CSV/JSON writers. Same CSV dialect as the telemetry export (src/telemetry/export.ts):
 * RFC 4180 quoting with LF line endings, null → empty field, booleans true/false, numbers via
 * String(n) without rounding, non-finite numbers throw. Drives use telemetry `runsToCsv`.
 * Column orders follow the field order of the interfaces in schema.ts.
 */

export const MAP_RECORD_COLUMNS: readonly (keyof MapRecord)[] = [
  'experiment_id',
  'map_id',
  'random_seed',
  'grid_width',
  'grid_height',
  'cell_size_m',
  'obstacle_density',
  'obstacle_count',
  'actual_density',
  'start_col',
  'start_row',
  'goal_col',
  'goal_row',
  'start_goal_octile',
  'reachable',
  'map_generation_method',
  'generation_status',
  'failure_reason',
]

export const PLANNING_RECORD_COLUMNS: readonly (keyof PlanningRecord)[] = [
  'experiment_id',
  'map_id',
  'random_seed',
  'grid_width',
  'obstacle_density',
  'algorithm',
  'algorithm_key',
  'heuristic_weight',
  'algorithm_parameters',
  'termination_reason',
  'error_message',
  'path_found',
  'path_cost',
  'path_length_m',
  'path_cells',
  'nodes_expanded',
  'nodes_generated',
  'reference_cost',
  'optimality_gap',
  'timing_iterations',
  'timing_repeats',
  'planning_time_ms_median',
  'planning_time_ms_mean',
  'planning_time_ms_min',
  'planning_time_ms_p90',
]

export const TIMING_SAMPLE_COLUMNS: readonly (keyof TimingSample)[] = [
  'experiment_id',
  'map_id',
  'random_seed',
  'algorithm_key',
  'repeat_index',
  'iterations',
  'time_ms_per_search',
]

export function mapsToCsv(maps: readonly MapRecord[]): string {
  return toCsv(maps, MAP_RECORD_COLUMNS)
}

export function planningToCsv(planning: readonly PlanningRecord[]): string {
  return toCsv(planning, PLANNING_RECORD_COLUMNS)
}

export function timingsToCsv(timings: readonly TimingSample[]): string {
  return toCsv(timings, TIMING_SAMPLE_COLUMNS)
}

export function experimentToJson(experiment: ExperimentRecord): string {
  return toStrictJson(experiment)
}

/**
 * Parses the CSV dialect written above back into string fields (header row included), for
 * re-reading exported files. Accepts LF or CRLF line ends; a trailing line end is optional.
 * Throws on malformed quoting.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  /** True once the current row has consumed any character, so a lone `""` last row is kept. */
  let inRow = false
  let i = 0
  const endRow = () => {
    row.push(field)
    rows.push(row)
    row = []
    field = ''
    inRow = false
  }
  while (i < text.length) {
    const ch = text[i]
    inRow = true
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        quoted = false
        i++
        const next = text[i]
        if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') {
          throw new SyntaxError(`unexpected character after closing quote at offset ${i}`)
        }
        continue
      }
      field += ch
      i++
      continue
    }
    if (ch === '"') {
      if (field !== '') throw new SyntaxError(`quote inside an unquoted field at offset ${i}`)
      quoted = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\r' && text[i + 1] === '\n') {
      endRow()
      i++
    } else if (ch === '\n') {
      endRow()
    } else {
      field += ch
    }
    i++
  }
  if (quoted) throw new SyntaxError('unterminated quoted field')
  if (inRow) endRow()
  return rows
}
