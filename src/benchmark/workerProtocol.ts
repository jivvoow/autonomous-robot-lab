import { buildDataset, runsToCsv } from '../telemetry/export'
import type { DatasetEnvironment } from '../telemetry/schema'
import { validateDataset } from '../telemetry/validate'
import type { ExperimentData, WorkerRequest, WorkerResponse } from './analytics'
import { parseExperimentFiles } from './records'
import { experimentToJson, mapsToCsv, planningToCsv, timingsToCsv } from './export'
import { runBenchmark, type BenchmarkProgress } from './runner'
import { BENCHMARK_SCHEMA_VERSION, MAP_GENERATOR_VERSION, type BenchmarkEnvironment, type ExperimentRecord } from './schema'
import { validateBenchmark } from './validate'

/*
 * Message handling of benchmark.worker.ts, kept free of worker globals so it can be unit-tested
 * with a fake clock and a fake `post`. Produces the same files as `npm run bench` (minus the
 * Node-only environment fields, which are null) and checks them the same way before posting.
 */

/** Minimum gap between progress messages; the last message of each phase is always sent. */
export const PROGRESS_INTERVAL_MS = 100
/** Issues listed in an error message before it is truncated. */
const MAX_REPORTED_ISSUES = 5

export interface WorkerHost {
  /** Monotonic ms clock used for timing and progress throttling (performance.now in the worker). */
  readonly now: () => number
  /** Wall clock for started_at / finished_at metadata only. */
  readonly wallClock: () => Date
  readonly userAgent: string | null
}

export interface BenchmarkRunOutput {
  readonly data: ExperimentData
  /** File name → text, as written by `npm run bench`. */
  readonly files: Readonly<Record<string, string>>
}

/** Thrown when the finished run fails its own consistency checks (a program error). */
export class BenchmarkValidationError extends Error {
  constructor(issues: readonly string[]) {
    const shown = issues.slice(0, MAX_REPORTED_ISSUES).join('; ')
    const more = issues.length > MAX_REPORTED_ISSUES ? ` (+${issues.length - MAX_REPORTED_ISSUES} more)` : ''
    super(`benchmark result failed validation: ${shown}${more}`)
    this.name = 'BenchmarkValidationError'
  }
}

/** Runs the benchmark and builds experiment.json + CSV texts and the typed data parsed back from them. */
export function runBenchmarkToFiles(request: WorkerRequest, host: WorkerHost, onProgress: (progress: BenchmarkProgress) => void): BenchmarkRunOutput {
  const { config } = request
  const environment: BenchmarkEnvironment = {
    app_version: request.appVersion,
    git_commit: null,
    git_dirty: null,
    node_version: null,
    os: null,
    cpu: null,
    user_agent: host.userAgent,
    clock: 'performance.now',
  }
  const driveEnvironment: DatasetEnvironment = {
    app_version: request.appVersion,
    git_commit: null,
    node_version: null,
    os: null,
    user_agent: host.userAgent,
  }
  const startedAt = host.wallClock().toISOString()
  const issues: string[] = []

  const result = runBenchmark(config, {
    now: host.now,
    onProgress,
    // Full drive samples exist only here; check them before the runner drops them.
    onDrive: (snapshot) => {
      for (const issue of validateDataset(buildDataset(snapshot, driveEnvironment, startedAt))) {
        issues.push(`drive ${issue.run_id ?? '-'}: ${issue.message}`)
      }
    },
  })
  const finishedAt = host.wallClock().toISOString()
  for (const issue of validateBenchmark(config, result)) issues.push(`${issue.where}: ${issue.message}`)
  if (issues.length > 0) throw new BenchmarkValidationError(issues)

  const experiment: ExperimentRecord = {
    schema_version: BENCHMARK_SCHEMA_VERSION,
    map_generator_version: MAP_GENERATOR_VERSION,
    started_at: startedAt,
    finished_at: finishedAt,
    config,
    environment,
    counts: {
      maps: result.maps.length,
      maps_failed: result.maps.filter((m) => m.generation_status === 'failed').length,
      planning_results: result.planning.length,
      planning_errors: result.planning.filter((r) => r.termination_reason === 'error').length,
      timing_samples: result.timings.length,
      drives: result.drives.length,
    },
  }
  const files = {
    'experiment.json': experimentToJson(experiment) + '\n',
    'maps.csv': mapsToCsv(result.maps),
    'planning.csv': planningToCsv(result.planning),
    'timings.csv': timingsToCsv(result.timings),
    'drives.csv': runsToCsv(result.drives),
  }
  // Parse the files back so Analytics shows exactly what a download contains.
  const data = parseExperimentFiles(
    {
      experimentJson: files['experiment.json'],
      mapsCsv: files['maps.csv'],
      planningCsv: files['planning.csv'],
      drivesCsv: files['drives.csv'],
      timingsCsv: files['timings.csv'],
    },
    'browser',
  )
  return { data, files }
}

/** Handles one request: posts throttled progress, then exactly one `done` or `error`. */
export function handleWorkerRequest(request: WorkerRequest, post: (message: WorkerResponse) => void, host: WorkerHost): void {
  if (request?.type !== 'run') {
    post({ type: 'error', message: `unknown request type: ${String((request as { type?: unknown } | null)?.type)}` })
    return
  }
  let lastPhase: BenchmarkProgress['phase'] | null = null
  let lastPost = -Infinity
  const onProgress = ({ phase, done, total }: BenchmarkProgress) => {
    const t = host.now()
    if (phase === lastPhase && done !== total && t - lastPost < PROGRESS_INTERVAL_MS) return
    lastPhase = phase
    lastPost = t
    post({ type: 'progress', phase, done, total })
  }
  let output: BenchmarkRunOutput
  try {
    output = runBenchmarkToFiles(request, host, onProgress)
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? `${error.name}: ${error.message}` : String(error) })
    return
  }
  post({ type: 'done', data: output.data, files: output.files })
}
