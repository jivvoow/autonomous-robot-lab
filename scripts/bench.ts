/*
 * Navigation benchmark CLI: `npm run bench -- --preset quick|full [--seed n] [--id id]
 * [--out dir] [--save-layouts] [--force]`.
 *
 * Generates the dataset with the environment-agnostic runner (src/benchmark/runner.ts), writes
 * experiment.json, maps.csv, planning.csv, timings.csv, drives.csv (and layouts.json on request),
 * then re-reads the files and validates them. Wall-clock time (Date) is used only for the
 * started_at/finished_at metadata and progress output, never inside the experiment.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import {
  experimentToJson,
  MAP_RECORD_COLUMNS,
  mapsToCsv,
  parseCsv,
  PLANNING_RECORD_COLUMNS,
  planningToCsv,
  TIMING_SAMPLE_COLUMNS,
  timingsToCsv,
} from '../src/benchmark/export'
import { runBenchmark, type BenchmarkProgress } from '../src/benchmark/runner'
import {
  BENCHMARK_SCHEMA_VERSION,
  MAP_GENERATOR_VERSION,
  type BenchmarkConfig,
  type BenchmarkEnvironment,
  type ExperimentRecord,
} from '../src/benchmark/schema'
import { validateBenchmark } from '../src/benchmark/validate'
import { buildDataset, runsToCsv, toStrictJson } from '../src/telemetry/export'
import { DRIVE_RUN_COLUMNS, type DatasetEnvironment } from '../src/telemetry/schema'
import { validateDataset } from '../src/telemetry/validate'

const DEFAULT_SEED = 20261124
const CELL_SIZE_M = 0.5
const PROGRESS_INTERVAL_MS = 2000
const OUTPUT_FILES = ['experiment.json', 'maps.csv', 'planning.csv', 'timings.csv', 'drives.csv', 'layouts.json'] as const
const EXIT_FAILURE = 1
const EXIT_USAGE = 2

type PresetName = 'quick' | 'full'
type PresetConfig = Omit<BenchmarkConfig, 'experiment_id' | 'base_seed'>

const PRESETS: Record<PresetName, PresetConfig> = {
  quick: {
    grid_sizes: [20],
    cell_size_m: CELL_SIZE_M,
    obstacle_densities: [0.1, 0.3],
    maps_per_condition: 3,
    algorithms: [{ algorithm: 'astar' }, { algorithm: 'dijkstra' }, { algorithm: 'weighted-astar', weight: 2 }],
    warmup_searches: 50,
    timing_repeats: 3,
    min_batch_ms: 1,
    max_batch_iterations: 10000,
    run_drives: true,
  },
  full: {
    grid_sizes: [20, 50, 100],
    cell_size_m: CELL_SIZE_M,
    obstacle_densities: [0.05, 0.1, 0.2, 0.3, 0.4],
    maps_per_condition: 40,
    algorithms: [
      { algorithm: 'astar' },
      { algorithm: 'dijkstra' },
      { algorithm: 'weighted-astar', weight: 1.5 },
      { algorithm: 'weighted-astar', weight: 2 },
      { algorithm: 'weighted-astar', weight: 3 },
    ],
    warmup_searches: 200,
    timing_repeats: 10,
    min_batch_ms: 2,
    max_batch_iterations: 10000,
    run_drives: true,
  },
}

const USAGE = `Usage: npm run bench -- --preset quick|full [options]
  --seed <n>        base seed, integer in [0, 2^32) (default ${DEFAULT_SEED})
  --id <id>         experiment_id (default bench-<preset>-s<seed>)
  --out <dir>       output directory (default data/benchmarks/<id>)
  --save-layouts    also write layouts.json (obstacle cells of every map)
  --force           overwrite an existing output directory`

class UsageError extends Error {}

interface CliOptions {
  preset: PresetName
  seed: number
  id: string
  out: string
  saveLayouts: boolean
  force: boolean
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv: readonly string[]): CliOptions {
  let preset: PresetName | null = null
  let seed = DEFAULT_SEED
  let id: string | null = null
  let out: string | null = null
  let saveLayouts = false
  let force = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (next === undefined || next.startsWith('--')) throw new UsageError(`${arg} needs a value`)
      return next
    }
    switch (arg) {
      case '--preset': {
        const name = value()
        if (name !== 'quick' && name !== 'full') throw new UsageError(`unknown preset "${name}"`)
        preset = name
        break
      }
      case '--seed': {
        const text = value()
        seed = Number(text)
        if (!/^\d+$/.test(text) || seed >= 2 ** 32) throw new UsageError(`--seed must be an integer in [0, 2^32), got "${text}"`)
        break
      }
      case '--id':
        id = value()
        if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new UsageError('--id may only contain letters, digits, ".", "_" and "-"')
        break
      case '--out':
        out = value()
        break
      case '--save-layouts':
        saveLayouts = true
        break
      case '--force':
        force = true
        break
      default:
        throw new UsageError(`unknown argument "${arg}"`)
    }
  }
  if (preset === null) throw new UsageError('--preset is required')
  const experimentId = id ?? `bench-${preset}-s${seed}`
  return {
    preset,
    seed,
    id: experimentId,
    out: out === null ? path.join(REPO_ROOT, 'data', 'benchmarks', experimentId) : path.resolve(out),
    saveLayouts,
    force,
  }
}

/** Trimmed stdout of a git command, or null when git (or the repository) is unavailable. */
function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

function collectEnvironment(): BenchmarkEnvironment {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf-8')) as { version: string }
  const commit = git(['rev-parse', 'HEAD'])
  const status = commit === null ? null : git(['status', '--porcelain'])
  return {
    app_version: pkg.version,
    git_commit: commit,
    git_dirty: status === null ? null : status.length > 0,
    node_version: process.version,
    os: `${os.platform()} ${os.release()} ${os.arch()}`,
    cpu: os.cpus()[0]?.model ?? null,
    user_agent: null,
    clock: 'performance.now',
  }
}

function formatDuration(ms: number): string {
  const s = ms / 1000
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${(s % 60).toFixed(0)} s`
}

function main(): number {
  let options: CliOptions
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`bench: ${error.message}\n\n${USAGE}`)
      return EXIT_USAGE
    }
    throw error
  }

  if (existsSync(options.out) && !options.force) {
    console.error(`bench: output directory already exists: ${options.out}\n       use --force to overwrite or --out to choose another`)
    return EXIT_USAGE
  }

  const config: BenchmarkConfig = { experiment_id: options.id, base_seed: options.seed, ...PRESETS[options.preset] }
  const environment = collectEnvironment()
  const startedAt = new Date().toISOString()
  const wallStart = performance.now()
  console.log(`bench: ${options.id} (preset ${options.preset}, seed ${options.seed}) → ${options.out}`)
  if (environment.git_dirty) console.log('bench: note: the working tree has uncommitted changes (git_dirty = true)')

  // Drive samples are validated as each drive finishes, then dropped by the runner.
  const driveEnvironment: DatasetEnvironment = {
    app_version: environment.app_version,
    git_commit: environment.git_commit,
    node_version: environment.node_version,
    os: environment.os,
    user_agent: null,
  }
  const driveIssues: string[] = []
  let drivesChecked = 0
  let lastPrint = -Infinity
  const onProgress = ({ phase, done, total }: BenchmarkProgress) => {
    const t = performance.now()
    if (done !== total && t - lastPrint < PROGRESS_INTERVAL_MS) return
    lastPrint = t
    console.log(`  ${phase.padEnd(6)} ${done}/${total}  (${formatDuration(t - wallStart)})`)
  }

  const result = runBenchmark(config, {
    now: () => performance.now(),
    onProgress,
    onDrive: (snapshot) => {
      drivesChecked++
      for (const issue of validateDataset(buildDataset(snapshot, driveEnvironment, startedAt))) {
        driveIssues.push(`${issue.run_id ?? '-'}: ${issue.message}`)
      }
    },
  })
  const finishedAt = new Date().toISOString()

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

  mkdirSync(options.out, { recursive: true })
  // With --force, drop our own files from an earlier run so no stale layouts.json survives.
  for (const file of OUTPUT_FILES) rmSync(path.join(options.out, file), { force: true })
  const write = (file: string, text: string) => writeFileSync(path.join(options.out, file), text, 'utf-8')
  write('experiment.json', experimentToJson(experiment) + '\n')
  write('maps.csv', mapsToCsv(result.maps))
  write('planning.csv', planningToCsv(result.planning))
  write('timings.csv', timingsToCsv(result.timings))
  write('drives.csv', runsToCsv(result.drives))
  if (options.saveLayouts) write('layouts.json', toStrictJson(result.layouts) + '\n')

  // Validation: re-read what was written, then check invariants on the in-memory result.
  const fileIssues: string[] = []
  const reread = JSON.parse(readFileSync(path.join(options.out, 'experiment.json'), 'utf-8')) as ExperimentRecord
  if (JSON.stringify(reread.counts) !== JSON.stringify(experiment.counts)) fileIssues.push('experiment.json counts differ after re-reading')
  const checkCsv = (file: string, columns: readonly string[], expectedRows: number) => {
    const rows = parseCsv(readFileSync(path.join(options.out, file), 'utf-8'))
    if (rows.length === 0 || rows[0].join(',') !== columns.join(',')) fileIssues.push(`${file}: header differs from the column constant`)
    if (rows.length - 1 !== expectedRows) fileIssues.push(`${file}: ${rows.length - 1} rows, counts say ${expectedRows}`)
    if (rows.some((row) => row.length !== columns.length)) fileIssues.push(`${file}: a row has the wrong number of fields`)
  }
  checkCsv('maps.csv', MAP_RECORD_COLUMNS, experiment.counts.maps)
  checkCsv('planning.csv', PLANNING_RECORD_COLUMNS, experiment.counts.planning_results)
  checkCsv('timings.csv', TIMING_SAMPLE_COLUMNS, experiment.counts.timing_samples)
  checkCsv('drives.csv', DRIVE_RUN_COLUMNS, experiment.counts.drives)
  if (drivesChecked !== result.drives.length) fileIssues.push(`validated ${drivesChecked} drive snapshots, result has ${result.drives.length}`)
  const benchmarkIssues = validateBenchmark(config, result).map((issue) => `${issue.where}: ${issue.message}`)

  const reachable = result.maps.filter((m) => m.reachable === true).length
  const arrived = result.drives.filter((d) => d.arrival_success).length
  const c = experiment.counts
  console.log('')
  console.log(`bench: done in ${formatDuration(performance.now() - wallStart)}`)
  console.log(`  maps        ${c.maps} (${c.maps_failed} failed, ${reachable} reachable)`)
  console.log(`  planning    ${c.planning_results} rows (${c.planning_errors} errors)`)
  console.log(`  timings     ${c.timing_samples} batches`)
  console.log(`  drives      ${c.drives} (${arrived} arrived)`)
  console.log(`  environment node ${environment.node_version}, ${environment.os}, git ${environment.git_commit?.slice(0, 7) ?? 'n/a'}${environment.git_dirty ? ' (dirty)' : ''}`)
  console.log(`  output      ${options.out}`)
  const report = (label: string, issues: string[]) => {
    console.log(`  validation  ${label}: ${issues.length === 0 ? 'ok' : `${issues.length} issue(s)`}`)
    for (const issue of issues.slice(0, 20)) console.log(`    - ${issue}`)
  }
  report('files (headers, row counts)', fileIssues)
  report('benchmark invariants', benchmarkIssues)
  report(`drive datasets (${drivesChecked} runs incl. samples)`, driveIssues)

  return fileIssues.length + benchmarkIssues.length + driveIssues.length === 0 ? 0 : EXIT_FAILURE
}

try {
  process.exitCode = main()
} catch (error) {
  console.error('bench: failed:', error instanceof Error ? (error.stack ?? error.message) : error)
  process.exitCode = EXIT_FAILURE
}
