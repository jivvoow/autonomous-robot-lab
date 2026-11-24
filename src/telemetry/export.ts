import type { RecorderSnapshot } from './recorder'
import {
  DRIVE_RUN_COLUMNS,
  DRIVE_SAMPLE_COLUMNS,
  SAMPLE_INTERVAL_MS,
  TELEMETRY_SCHEMA_VERSION,
  type DatasetEnvironment,
  type DriveDataset,
  type DriveRun,
  type DriveSample,
} from './schema'

/*
 * Dataset export. CSV follows RFC 4180 except that lines end with LF (not CRLF), matching the
 * repository's line-ending policy: fields containing a comma, double quote, CR or LF are quoted
 * and inner quotes doubled; null is an empty field; booleans are `true`/`false`; numbers are
 * written with `String(n)` (no rounding). Non-finite numbers are never written: export throws.
 */

const NEEDS_QUOTING = /[",\r\n]/

/**
 * Wraps a recorder snapshot as a dataset. `sample_interval_ms` is the schema default
 * (SAMPLE_INTERVAL_MS), which every recorder in the app uses.
 */
export function buildDataset(
  snapshot: RecorderSnapshot,
  environment: DatasetEnvironment,
  generatedAt: string,
): DriveDataset {
  return {
    schema_version: TELEMETRY_SCHEMA_VERSION,
    generated_at: generatedAt,
    environment,
    sample_interval_ms: SAMPLE_INTERVAL_MS,
    runs: snapshot.runs,
    samples: snapshot.samples,
  }
}

export function datasetToJson(dataset: DriveDataset): string {
  return toStrictJson(dataset)
}

/** Pretty-printed JSON (2 spaces) that throws on non-finite numbers. */
export function toStrictJson(value: unknown): string {
  // JSON.stringify would silently turn NaN/Infinity into null; refuse instead.
  return JSON.stringify(
    value,
    (key, value: unknown) => {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new RangeError(`Non-finite number in field "${key}": ${value}`)
      }
      return value
    },
    2,
  )
}

function formatField(value: unknown, column: string): string {
  if (value === null) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError(`Non-finite number in column "${column}": ${value}`)
    return String(value)
  }
  if (typeof value === 'string') return NEEDS_QUOTING.test(value) ? `"${value.replaceAll('"', '""')}"` : value
  throw new TypeError(`Unsupported value in column "${column}": ${String(value)}`)
}

/** CSV with a header row; one line per row with the given columns in order (other keys are omitted). */
export function toCsv<T>(rows: readonly T[], columns: readonly (keyof T & string)[]): string {
  const lines = [columns.map((column) => formatField(column, 'header')).join(',')]
  for (const row of rows) lines.push(columns.map((column) => formatField(row[column], column)).join(','))
  return lines.join('\n') + '\n'
}

/** One row per run in DRIVE_RUN_COLUMNS order; extra keys such as `map` are omitted. */
export function runsToCsv(runs: readonly DriveRun[]): string {
  return toCsv(runs, DRIVE_RUN_COLUMNS)
}

export function samplesToCsv(samples: readonly DriveSample[]): string {
  return toCsv(samples, DRIVE_SAMPLE_COLUMNS)
}
