import { DRIVE_RUN_COLUMNS, type DriveRun } from '../telemetry/schema'
import type { ExperimentData } from './analytics'
import { MAP_RECORD_COLUMNS, PLANNING_RECORD_COLUMNS, TIMING_SAMPLE_COLUMNS, parseCsv } from './export'
import { validateConfig } from './runner'
import { BENCHMARK_SCHEMA_VERSION, type ExperimentRecord, type MapRecord, type PlanningRecord, type TimingSample } from './schema'

/*
 * Typed readers for one benchmark experiment: experiment.json and the CSV files (the inverse of
 * the writers in export.ts and telemetry `runsToCsv`), plus parseExperimentFiles, which checks
 * the row counts against experiment.json. Strict by design — a dataset shown in the UI must be exactly what was
 * written, so any surprise throws a CsvFormatError instead of being coerced:
 *   - the header must equal the column constant (same names, same order);
 *   - every row must have exactly one field per column;
 *   - numbers must look like JavaScript `String(n)` output and be finite; integer columns must
 *     hold integers;
 *   - booleans are exactly `true` / `false`;
 *   - an empty field is null, and only allowed in nullable columns;
 *   - enum columns only accept the values the schema allows.
 * Limitation (inherited from the CSV dialect): a nullable string column cannot carry the empty
 * string — the writers emit '' for both, and it reads back as null.
 */

export class CsvFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CsvFormatError'
  }
}

type FieldKind =
  | { readonly type: 'string'; readonly nullable: boolean }
  | { readonly type: 'number'; readonly nullable: boolean; readonly integer: boolean }
  | { readonly type: 'boolean'; readonly nullable: boolean }
  | { readonly type: 'enum'; readonly nullable: boolean; readonly values: readonly string[] }

type FieldSpec<T> = { readonly [K in keyof T]-?: FieldKind }

const str: FieldKind = { type: 'string', nullable: false }
const strOrNull: FieldKind = { type: 'string', nullable: true }
const num: FieldKind = { type: 'number', nullable: false, integer: false }
const numOrNull: FieldKind = { type: 'number', nullable: true, integer: false }
const int: FieldKind = { type: 'number', nullable: false, integer: true }
const intOrNull: FieldKind = { type: 'number', nullable: true, integer: true }
const bool: FieldKind = { type: 'boolean', nullable: false }
const boolOrNull: FieldKind = { type: 'boolean', nullable: true }
const oneOf = (...values: string[]): FieldKind => ({ type: 'enum', nullable: false, values })

/** Plain decimal or exponent notation, as produced by String(n) for finite numbers. */
const NUMBER_PATTERN = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i

const ALGORITHMS = ['astar', 'dijkstra', 'weighted-astar']

const MAP_SPEC: FieldSpec<MapRecord> = {
  experiment_id: str,
  map_id: str,
  random_seed: int,
  grid_width: int,
  grid_height: int,
  cell_size_m: num,
  obstacle_density: num,
  obstacle_count: intOrNull,
  actual_density: numOrNull,
  start_col: intOrNull,
  start_row: intOrNull,
  goal_col: intOrNull,
  goal_row: intOrNull,
  start_goal_octile: numOrNull,
  reachable: boolOrNull,
  map_generation_method: str,
  generation_status: oneOf('ok', 'failed'),
  failure_reason: strOrNull,
}

const PLANNING_SPEC: FieldSpec<PlanningRecord> = {
  experiment_id: str,
  map_id: str,
  random_seed: int,
  grid_width: int,
  obstacle_density: num,
  algorithm: oneOf(...ALGORITHMS),
  algorithm_key: str,
  heuristic_weight: numOrNull,
  algorithm_parameters: str,
  termination_reason: oneOf('found', 'no_path', 'invalid_input', 'error'),
  error_message: strOrNull,
  path_found: bool,
  path_cost: numOrNull,
  path_length_m: numOrNull,
  path_cells: intOrNull,
  nodes_expanded: intOrNull,
  nodes_generated: intOrNull,
  reference_cost: numOrNull,
  optimality_gap: numOrNull,
  timing_iterations: intOrNull,
  timing_repeats: int,
  planning_time_ms_median: numOrNull,
  planning_time_ms_mean: numOrNull,
  planning_time_ms_min: numOrNull,
  planning_time_ms_p90: numOrNull,
}

const TIMING_SPEC: FieldSpec<TimingSample> = {
  experiment_id: str,
  map_id: str,
  random_seed: int,
  algorithm_key: str,
  repeat_index: int,
  iterations: int,
  time_ms_per_search: num,
}

const DRIVE_SPEC: FieldSpec<DriveRun> = {
  run_id: str,
  source: oneOf('manual', 'auto'),
  experiment_id: strOrNull,
  map_id: str,
  algorithm: oneOf('astar', 'mlp_policy'),
  grid_width: int,
  grid_height: int,
  cell_size_m: num,
  obstacle_count: int,
  start_col: int,
  start_row: int,
  start_x: num,
  start_z: num,
  goal_col: int,
  goal_row: int,
  planned_path_length_m: numOrNull,
  last_planned_path_length_m: numOrNull,
  total_distance_m: num,
  travel_time_s: num,
  paused_time_s: num,
  elapsed_time_s: num,
  replan_count: int,
  arrival_success: bool,
  final_status: oneOf('idle', 'moving', 'paused', 'arrived', 'unreachable', 'stuck'),
  end_reason: oneOf('arrived', 'cancelled', 'superseded', 'in_progress', 'no_path', 'timeout', 'error'),
  sample_count: int,
  samples_truncated: bool,
  started_at: strOrNull,
  error_message: strOrNull,
}

function convert(raw: string, kind: FieldKind, where: () => string): unknown {
  if (raw === '') {
    if (kind.nullable) return null
    // A required string column may legitimately be empty (e.g. map_id of a failed map).
    if (kind.type === 'string') return ''
    throw new CsvFormatError(`${where()}: empty value in a non-nullable column`)
  }
  switch (kind.type) {
    case 'string':
      return raw
    case 'number': {
      if (!NUMBER_PATTERN.test(raw)) throw new CsvFormatError(`${where()}: "${raw}" is not a number`)
      const value = Number(raw)
      if (!Number.isFinite(value)) throw new CsvFormatError(`${where()}: "${raw}" is not a finite number`)
      if (kind.integer && !Number.isInteger(value)) throw new CsvFormatError(`${where()}: "${raw}" is not an integer`)
      return value
    }
    case 'boolean':
      if (raw === 'true') return true
      if (raw === 'false') return false
      throw new CsvFormatError(`${where()}: "${raw}" is not true/false`)
    case 'enum':
      if (!kind.values.includes(raw)) throw new CsvFormatError(`${where()}: "${raw}" is not one of ${kind.values.join(', ')}`)
      return raw
  }
}

function parseRecords<T>(text: string, columns: readonly (keyof T & string)[], spec: FieldSpec<T>, file: string): T[] {
  let rows: string[][]
  try {
    rows = parseCsv(text)
  } catch (error) {
    throw new CsvFormatError(`${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (rows.length === 0) throw new CsvFormatError(`${file}: missing header row`)
  const header = rows[0]
  if (header.length !== columns.length || header.some((name, i) => name !== columns[i])) {
    throw new CsvFormatError(`${file}: header differs from the expected columns (${columns.join(',')})`)
  }
  const kinds = columns.map((column) => spec[column])
  const records: T[] = []
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]
    // Line numbers are 1-based and count the header (valid while fields contain no line breaks).
    if (row.length !== columns.length) {
      throw new CsvFormatError(`${file} line ${r + 1}: ${row.length} fields, expected ${columns.length}`)
    }
    const record: Record<string, unknown> = {}
    for (let c = 0; c < columns.length; c++) {
      record[columns[c]] = convert(row[c], kinds[c], () => `${file} line ${r + 1}, column ${columns[c]}`)
    }
    records.push(record as T)
  }
  return records
}

export function parseMapsCsv(text: string): MapRecord[] {
  return parseRecords<MapRecord>(text, MAP_RECORD_COLUMNS, MAP_SPEC, 'maps.csv')
}

export function parsePlanningCsv(text: string): PlanningRecord[] {
  return parseRecords<PlanningRecord>(text, PLANNING_RECORD_COLUMNS, PLANNING_SPEC, 'planning.csv')
}

export function parseTimingsCsv(text: string): TimingSample[] {
  return parseRecords<TimingSample>(text, TIMING_SAMPLE_COLUMNS, TIMING_SPEC, 'timings.csv')
}

/** drives.csv of a benchmark (telemetry `runsToCsv` format). */
export function parseDrivesCsv(text: string): DriveRun[] {
  return parseRecords<DriveRun>(text, DRIVE_RUN_COLUMNS, DRIVE_SPEC, 'drives.csv')
}

export interface ExperimentFiles {
  readonly experimentJson: string
  readonly mapsCsv: string
  readonly planningCsv: string
  readonly drivesCsv: string
  /** Optional: raw timings are large and not needed by the Analytics charts. */
  readonly timingsCsv?: string
}

export class DatasetError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DatasetError'
  }
}

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ensure(condition: boolean, message: string): asserts condition {
  if (!condition) throw new DatasetError(`experiment.json: ${message}`)
}

const isString = (v: unknown): v is string => typeof v === 'string'
const isStringOrNull = (v: unknown) => v === null || typeof v === 'string'
const isCount = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0

/** Parses and shape-checks experiment.json. Throws DatasetError (or SyntaxError for invalid JSON). */
export function parseExperimentJson(text: string): ExperimentRecord {
  const value: unknown = JSON.parse(text)
  ensure(isObject(value), 'not a JSON object')
  ensure(isString(value.schema_version), 'schema_version missing')
  // Same major version as this build: field meanings may differ otherwise.
  ensure(
    value.schema_version.split('.')[0] === BENCHMARK_SCHEMA_VERSION.split('.')[0],
    `schema_version ${value.schema_version} is not compatible with ${BENCHMARK_SCHEMA_VERSION}`,
  )
  ensure(isString(value.map_generator_version), 'map_generator_version missing')
  ensure(isString(value.started_at) && isString(value.finished_at), 'started_at/finished_at missing')

  const config = value.config
  ensure(isObject(config), 'config missing')
  ensure(isString(config.experiment_id), 'config.experiment_id missing')
  for (const key of ['base_seed', 'cell_size_m', 'maps_per_condition', 'warmup_searches', 'timing_repeats', 'min_batch_ms', 'max_batch_iterations']) {
    ensure(typeof config[key] === 'number', `config.${key} is not a number`)
  }
  ensure(Array.isArray(config.grid_sizes) && config.grid_sizes.every((v) => typeof v === 'number'), 'config.grid_sizes is not a number array')
  ensure(
    Array.isArray(config.obstacle_densities) && config.obstacle_densities.every((v) => typeof v === 'number'),
    'config.obstacle_densities is not a number array',
  )
  ensure(
    Array.isArray(config.algorithms) &&
      config.algorithms.every(
        (a) => isObject(a) && ['astar', 'dijkstra', 'weighted-astar'].includes(a.algorithm as string) && (a.weight === undefined || typeof a.weight === 'number'),
      ),
    'config.algorithms is malformed',
  )
  ensure(typeof config.run_drives === 'boolean', 'config.run_drives is not a boolean')

  const env = value.environment
  ensure(isObject(env), 'environment missing')
  ensure(isString(env.app_version) && isString(env.clock), 'environment.app_version/clock missing')
  for (const key of ['git_commit', 'node_version', 'os', 'cpu', 'user_agent']) ensure(isStringOrNull(env[key]), `environment.${key} is not a string or null`)
  ensure(env.git_dirty === null || typeof env.git_dirty === 'boolean', 'environment.git_dirty is not a boolean or null')

  const counts = value.counts
  ensure(isObject(counts), 'counts missing')
  for (const key of ['maps', 'maps_failed', 'planning_results', 'planning_errors', 'timing_samples', 'drives']) {
    ensure(isCount(counts[key]), `counts.${key} is not a non-negative integer`)
  }

  const record = value as unknown as ExperimentRecord
  try {
    validateConfig(record.config)
  } catch (error) {
    throw new DatasetError(`experiment.json: ${error instanceof Error ? error.message : String(error)}`)
  }
  return record
}

/** Parses one experiment's files. Throws DatasetError / CsvFormatError on any inconsistency. */
export function parseExperimentFiles(files: ExperimentFiles, source: 'committed' | 'browser'): ExperimentData {
  const experiment = parseExperimentJson(files.experimentJson)
  const maps = parseMapsCsv(files.mapsCsv)
  const planning = parsePlanningCsv(files.planningCsv)
  const drives = parseDrivesCsv(files.drivesCsv)
  const timings = files.timingsCsv === undefined ? [] : parseTimingsCsv(files.timingsCsv)

  const c = experiment.counts
  const mismatch = (file: string, rows: number, expected: number) => {
    if (rows !== expected) throw new DatasetError(`${file}: ${rows} rows, experiment.json counts say ${expected}`)
  }
  mismatch('maps.csv', maps.length, c.maps)
  mismatch('maps.csv (failed)', maps.filter((m) => m.generation_status === 'failed').length, c.maps_failed)
  mismatch('planning.csv', planning.length, c.planning_results)
  mismatch('planning.csv (errors)', planning.filter((r) => r.termination_reason === 'error').length, c.planning_errors)
  mismatch('drives.csv', drives.length, c.drives)
  if (files.timingsCsv !== undefined) mismatch('timings.csv', timings.length, c.timing_samples)

  const id = experiment.config.experiment_id
  const foreign = [...maps, ...planning, ...timings].find((row) => row.experiment_id !== id) ?? drives.find((d) => d.experiment_id !== id)
  if (foreign) throw new DatasetError(`rows of experiment "${String(foreign.experiment_id)}" in a dataset of "${id}"`)

  return { source, experiment, maps, planning, timings, drives }
}
