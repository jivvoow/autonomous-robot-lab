/*
 * Imitation-learning dataset CLI: `npm run ml:data -- [--id ml-v1] [--out dir] [--force] [--quick]`.
 *
 * Generates the splits of DEFAULT_SPLITS (src/ml/schema.ts) with src/ml/dataset.ts, runs the
 * leakage / balance report (src/ml/leakage.ts) against each other and benchmark v1, writes
 *   <out>/<split>/samples.csv, windows.u8, goal.f32, episodes.csv   and   <out>/manifest.json,
 * then re-reads every file and verifies sizes, row counts, hashes and a seeded random subset of
 * rows recomputed from regenerated maps. Wall-clock time (Date) is used only for the
 * started_at/finished_at metadata and progress output, never inside the generation.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { parseCsv } from '../src/benchmark/export'
import { generateMap, type GeneratedMap } from '../src/benchmark/mapGenerator'
import { createRng, randomInt } from '../src/benchmark/prng'
import { MAP_GENERATOR_VERSION, type BenchmarkEnvironment } from '../src/benchmark/schema'
import {
  bytesToGoals,
  EPISODE_COLUMNS,
  episodesToCsv,
  generateDataset,
  goalsToBytes,
  ML_CELL_SIZE_M,
  SAMPLE_COLUMNS,
  samplesToCsv,
  type GenerationProgress,
  type SplitData,
} from '../src/ml/dataset'
import { costToGoField, expertTrajectory, optimalActionMask } from '../src/ml/expert'
import { applySymmetry, observe, transformAction, transformMask, validActionMask } from '../src/ml/features'
import { leakageReport, type LeakageReport } from '../src/ml/leakage'
import {
  ACTIONS,
  DEFAULT_SPLITS,
  FEATURE_VERSION,
  GOAL_DISTANCE_CLIP,
  GOAL_FEATURES,
  ML_SCHEMA_VERSION,
  SYMMETRIES,
  WINDOW_CELLS,
  WINDOW_SIZE,
  type SplitConfig,
  type SplitName,
} from '../src/ml/schema'
import { mapId, snapshotMap } from '../src/telemetry/mapSnapshot'
import { toStrictJson } from '../src/telemetry/export'

const DEFAULT_ID = 'ml-v1'
const QUICK_ID = 'ml-quick'
const QUICK_MAPS_PER_CONDITION = 2
const BENCHMARK_V1_MAPS = path.join('data', 'benchmarks', 'bench-full-s20261124', 'maps.csv')
/** Rows per split re-derived from scratch after writing (seeded, so the same rows every run). */
const VERIFY_ROWS_PER_SPLIT = 1000
const VERIFY_SEED = 0x7e51f1
const PROGRESS_INTERVAL_MS = 2000
const FLOAT32_BYTES = 4
const DATA_FILES = ['samples.csv', 'windows.u8', 'goal.f32', 'episodes.csv'] as const
const EXIT_FAILURE = 1
const EXIT_USAGE = 2

type DataFile = (typeof DATA_FILES)[number]

const USAGE = `Usage: npm run ml:data -- [options]
  --id <id>     dataset id (default ${DEFAULT_ID}; ${QUICK_ID} with --quick)
  --out <dir>   output directory (default data/ml/<id>)
  --quick       tiny smoke-test config (${QUICK_MAPS_PER_CONDITION} maps per condition), never for real data
  --force       overwrite an existing output directory`

class UsageError extends Error {}

interface CliOptions {
  id: string
  out: string
  force: boolean
  quick: boolean
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv: readonly string[]): CliOptions {
  let id: string | null = null
  let out: string | null = null
  let force = false
  let quick = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (next === undefined || next.startsWith('--')) throw new UsageError(`${arg} needs a value`)
      return next
    }
    switch (arg) {
      case '--id':
        id = value()
        if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new UsageError('--id may only contain letters, digits, ".", "_" and "-"')
        break
      case '--out':
        out = value()
        break
      case '--force':
        force = true
        break
      case '--quick':
        quick = true
        break
      default:
        throw new UsageError(`unknown argument "${arg}"`)
    }
  }
  const datasetId = id ?? (quick ? QUICK_ID : DEFAULT_ID)
  return { id: datasetId, out: out === null ? path.join(REPO_ROOT, 'data', 'ml', datasetId) : path.resolve(out), force, quick }
}

/** Trimmed stdout of a git command, or null when git (or the repository) is unavailable. */
function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

type Environment = Omit<BenchmarkEnvironment, 'user_agent' | 'clock'>

function collectEnvironment(): Environment {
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
  }
}

function formatDuration(ms: number): string {
  const s = ms / 1000
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${(s % 60).toFixed(0)} s`
}

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function percent(value: number | null, digits = 1): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(digits)}%`
}

function loadBenchmarkMapIds(): Set<string> {
  const rows = parseCsv(readFileSync(path.join(REPO_ROOT, BENCHMARK_V1_MAPS), 'utf-8'))
  const column = rows[0]?.indexOf('map_id') ?? -1
  if (column < 0) throw new Error(`${BENCHMARK_V1_MAPS}: no map_id column`)
  return new Set(rows.slice(1).map((row) => row[column]).filter((id) => id !== ''))
}

interface SplitCounts {
  maps: number
  failed: number
  reachable: number
  unreachable: number
  states: number
  samples: number
}

function countSplit(data: SplitData): SplitCounts {
  return {
    maps: data.episodes.length,
    failed: data.episodes.filter((e) => e.generation_status === 'failed').length,
    reachable: data.episodes.filter((e) => e.reachable === true).length,
    unreachable: data.episodes.filter((e) => e.reachable === false).length,
    states: data.episodes.reduce((sum, e) => sum + e.states, 0),
    samples: data.samples.length,
  }
}

interface FileEntry {
  bytes: number
  sha256: string
}

function fileContents(data: SplitData): Record<DataFile, Uint8Array> {
  return {
    'samples.csv': new TextEncoder().encode(samplesToCsv(data.samples)),
    'windows.u8': data.windows,
    'goal.f32': goalsToBytes(data.goals),
    'episodes.csv': new TextEncoder().encode(episodesToCsv(data.episodes)),
  }
}

/** Re-reads one split directory and checks it against the manifest entries and fresh recomputation. */
function verifySplit(dir: string, split: SplitName, counts: SplitCounts, files: Record<DataFile, FileEntry>): { issues: string[]; rowsChecked: number } {
  const issues: string[] = []
  const read = (file: DataFile) => new Uint8Array(readFileSync(path.join(dir, file)))
  const contents = Object.fromEntries(DATA_FILES.map((file) => [file, read(file)])) as Record<DataFile, Uint8Array>
  for (const file of DATA_FILES) {
    if (contents[file].length !== files[file].bytes) issues.push(`${split}/${file}: ${contents[file].length} bytes, manifest says ${files[file].bytes}`)
    if (sha256(contents[file]) !== files[file].sha256) issues.push(`${split}/${file}: SHA-256 differs from the manifest`)
  }
  const n = counts.samples
  if (contents['windows.u8'].length !== n * WINDOW_CELLS) issues.push(`${split}/windows.u8: ${contents['windows.u8'].length} bytes, expected ${n} × ${WINDOW_CELLS}`)
  if (contents['goal.f32'].length !== n * GOAL_FEATURES * FLOAT32_BYTES) issues.push(`${split}/goal.f32: ${contents['goal.f32'].length} bytes, expected ${n} × ${GOAL_FEATURES * FLOAT32_BYTES}`)

  // samples.csv has no quoted fields (numbers, split names, hex ids), so splitting lines is exact.
  const text = new TextDecoder().decode(contents['samples.csv'])
  if (text.includes('"')) issues.push(`${split}/samples.csv: unexpected quoted field`)
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (lines[0] !== SAMPLE_COLUMNS.join(',')) issues.push(`${split}/samples.csv: header differs from SAMPLE_COLUMNS`)
  if (lines.length - 1 !== n) issues.push(`${split}/samples.csv: ${lines.length - 1} rows, counts say ${n}`)
  const episodes = parseCsv(new TextDecoder().decode(contents['episodes.csv']))
  if (episodes[0]?.join(',') !== EPISODE_COLUMNS.join(',')) issues.push(`${split}/episodes.csv: header differs from EPISODE_COLUMNS`)
  if (episodes.length - 1 !== counts.maps) issues.push(`${split}/episodes.csv: ${episodes.length - 1} rows, counts say ${counts.maps}`)
  if (issues.length > 0 || n === 0) return { issues, rowsChecked: 0 }

  const goals = bytesToGoals(contents['goal.f32'])
  const windows = contents['windows.u8']
  const column = (name: (typeof SAMPLE_COLUMNS)[number]) => SAMPLE_COLUMNS.indexOf(name)
  const rng = createRng(VERIFY_SEED)
  const rows = n <= VERIFY_ROWS_PER_SPLIT ? Array.from({ length: n }, (_, i) => i) : Array.from({ length: VERIFY_ROWS_PER_SPLIT }, () => randomInt(rng, n))
  // Expert results depend on (map, goal) only; the goal is the generated one for every row.
  const maps = new Map<number, GeneratedMap>()
  const experts = new Map<number, { field: Float64Array; expert: ReturnType<typeof expertTrajectory> }>()
  for (const i of rows) {
    const fields = lines[i + 1].split(',')
    const num = (name: (typeof SAMPLE_COLUMNS)[number]) => Number(fields[column(name)])
    const where = `${split} row ${i}`
    if (fields.length !== SAMPLE_COLUMNS.length) {
      issues.push(`${where}: ${fields.length} fields`)
      continue
    }
    const seed = num('map_seed')
    let generated = maps.get(seed)
    if (generated === undefined) {
      generated = generateMap({ size: num('grid_size'), cellSizeM: ML_CELL_SIZE_M, density: num('obstacle_density'), seed })
      maps.set(seed, generated)
    }
    if (generated.status !== 'ok') {
      issues.push(`${where}: map regeneration failed`)
      continue
    }
    const { map } = generated
    if (mapId(snapshotMap(map)) !== fields[column('map_id')]) issues.push(`${where}: map_id differs from the regenerated map`)
    const cell = { col: num('col'), row: num('row') }
    const goal = { col: num('goal_col'), row: num('goal_row') }
    const symmetry = num('symmetry')
    const expected = applySymmetry(symmetry, observe(map, cell, goal))
    const window = windows.subarray(i * WINDOW_CELLS, (i + 1) * WINDOW_CELLS)
    if (!expected.window.every((v, k) => v === window[k])) issues.push(`${where}: windows.u8 differs from recomputed observation`)
    const goalRow = goals.subarray(i * GOAL_FEATURES, (i + 1) * GOAL_FEATURES)
    if (!expected.goal.every((v, k) => Object.is(v, goalRow[k]))) issues.push(`${where}: goal.f32 differs from recomputed features`)

    let cached = experts.get(seed)
    if (cached === undefined) {
      cached = { field: costToGoField(map, generated.goal), expert: expertTrajectory(map, generated.start, generated.goal) }
      experts.set(seed, cached)
    }
    if (goal.col !== generated.goal.col || goal.row !== generated.goal.row) issues.push(`${where}: goal differs from the regenerated map`)
    const { field, expert } = cached
    const step = num('step_index')
    if (expert.termination !== 'found' || expert.actions[step] === undefined) {
      issues.push(`${where}: no expert action at step ${step}`)
      continue
    }
    const pathCell = expert.path[step]
    if (pathCell.col !== cell.col || pathCell.row !== cell.row) issues.push(`${where}: (col, row) is not step ${step} of the expert path`)
    if (transformAction(symmetry, expert.actions[step]) !== num('expert_action')) issues.push(`${where}: expert_action differs`)
    if (transformMask(symmetry, optimalActionMask(map, cell, field)) !== num('optimal_mask')) issues.push(`${where}: optimal_mask differs`)
    if (transformMask(symmetry, validActionMask(map, cell)) !== num('valid_mask')) issues.push(`${where}: valid_mask differs`)
    if (String(field[cell.row * map.spec.cols + cell.col]) !== fields[column('cost_to_go')]) issues.push(`${where}: cost_to_go differs`)
  }
  return { issues, rowsChecked: rows.length }
}

function main(): number {
  let options: CliOptions
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`ml:data: ${error.message}\n\n${USAGE}`)
      return EXIT_USAGE
    }
    throw error
  }
  if (existsSync(options.out) && !options.force) {
    console.error(`ml:data: output directory already exists: ${options.out}\n         use --force to overwrite or --out to choose another`)
    return EXIT_USAGE
  }

  const configs: SplitConfig[] = options.quick ? DEFAULT_SPLITS.map((c) => ({ ...c, maps_per_condition: QUICK_MAPS_PER_CONDITION })) : [...DEFAULT_SPLITS]
  const environment = collectEnvironment()
  const startedAt = new Date().toISOString()
  const wallStart = performance.now()
  console.log(`ml:data: ${options.id}${options.quick ? ' (QUICK smoke-test config)' : ''} → ${options.out}`)
  if (environment.git_dirty) console.log('ml:data: note: the working tree has uncommitted changes (git_dirty = true)')

  const v1MapIds = loadBenchmarkMapIds()
  let lastPrint = -Infinity
  const onProgress = ({ split, mapsDone, mapsTotal }: GenerationProgress) => {
    const t = performance.now()
    if (mapsDone !== mapsTotal && t - lastPrint < PROGRESS_INTERVAL_MS) return
    lastPrint = t
    console.log(`  ${split.padEnd(8)} ${mapsDone}/${mapsTotal} maps  (${formatDuration(t - wallStart)})`)
  }
  const splits = generateDataset(configs, onProgress)
  const generationMs = performance.now() - wallStart

  const leakageStart = performance.now()
  const leakage: LeakageReport = leakageReport(splits, v1MapIds)
  const leakageMs = performance.now() - leakageStart

  mkdirSync(options.out, { recursive: true })
  // With --force, drop our own outputs from an earlier run so nothing stale survives.
  rmSync(path.join(options.out, 'manifest.json'), { force: true })
  for (const split of ['train', 'val', 'test', 'test_ood'] satisfies SplitName[]) {
    for (const file of DATA_FILES) rmSync(path.join(options.out, split, file), { force: true })
  }

  const counts = {} as Record<SplitName, SplitCounts>
  const files = {} as Record<SplitName, Record<DataFile, FileEntry>>
  for (const data of splits) {
    const dir = path.join(options.out, data.split)
    mkdirSync(dir, { recursive: true })
    counts[data.split] = countSplit(data)
    const contents = fileContents(data)
    const entries = {} as Record<DataFile, FileEntry>
    for (const file of DATA_FILES) {
      writeFileSync(path.join(dir, file), contents[file])
      entries[file] = { bytes: contents[file].length, sha256: sha256(contents[file]) }
    }
    files[data.split] = entries
  }

  const verifyStart = performance.now()
  const verification: Record<string, { rows_checked: number; issues: string[] }> = {}
  const verifyIssues: string[] = []
  for (const data of splits) {
    const { issues, rowsChecked } = verifySplit(path.join(options.out, data.split), data.split, counts[data.split], files[data.split])
    verification[data.split] = { rows_checked: rowsChecked, issues }
    verifyIssues.push(...issues)
  }
  const verifyMs = performance.now() - verifyStart
  const finishedAt = new Date().toISOString()

  const manifest = {
    dataset_id: options.id,
    quick: options.quick,
    ml_schema_version: ML_SCHEMA_VERSION,
    feature_version: FEATURE_VERSION,
    window_size: WINDOW_SIZE,
    window_cells: WINDOW_CELLS,
    goal_features: GOAL_FEATURES,
    goal_distance_clip: GOAL_DISTANCE_CLIP,
    actions: ACTIONS.map((a) => a.name),
    symmetries: SYMMETRIES.map((s) => s.name),
    map_generator_version: MAP_GENERATOR_VERSION,
    cell_size_m: ML_CELL_SIZE_M,
    binary_layout: {
      'windows.u8': `uint8, N rows × ${WINDOW_CELLS} (row-major ${WINDOW_SIZE}×${WINDOW_SIZE}, 1 = blocked)`,
      'goal.f32': `float32 little-endian, N rows × ${GOAL_FEATURES}`,
    },
    split_configs: configs,
    benchmark_v1_maps: { file: BENCHMARK_V1_MAPS.split(path.sep).join('/'), map_ids: v1MapIds.size },
    environment,
    started_at: startedAt,
    finished_at: finishedAt,
    timings_ms: { generation: Math.round(generationMs), leakage: Math.round(leakageMs), verification: Math.round(verifyMs) },
    counts,
    files,
    leakage,
    verification,
  }
  const manifestPath = path.join(options.out, 'manifest.json')
  writeFileSync(manifestPath, toStrictJson(manifest) + '\n', 'utf-8')
  const reread = JSON.parse(readFileSync(manifestPath, 'utf-8')) as typeof manifest
  if (JSON.stringify(reread.counts) !== JSON.stringify(counts) || JSON.stringify(reread.files) !== JSON.stringify(files)) {
    verifyIssues.push('manifest.json counts/files differ after re-reading')
  }

  printSummary(options, splits, counts, files, leakage, verification, environment, performance.now() - wallStart)
  const report = (label: string, issues: readonly string[]) => {
    console.log(`  ${label}: ${issues.length === 0 ? 'ok' : `${issues.length} issue(s)`}`)
    for (const issue of issues.slice(0, 20)) console.log(`    - ${issue}`)
  }
  console.log('checks')
  report('leakage hard checks (map_id overlap, identical/symmetric layouts across splits)', leakage.hard_failures)
  report('files (sizes, row counts, hashes, recomputed rows)', verifyIssues)
  return leakage.hard_failures.length + verifyIssues.length === 0 ? 0 : EXIT_FAILURE
}

function printSummary(
  options: CliOptions,
  splits: readonly SplitData[],
  counts: Record<SplitName, SplitCounts>,
  files: Record<SplitName, Record<DataFile, FileEntry>>,
  leakage: LeakageReport,
  verification: Record<string, { rows_checked: number }>,
  environment: Environment,
  totalMs: number,
): void {
  console.log('')
  console.log(`ml:data: done in ${formatDuration(totalMs)}`)
  console.log(`  environment node ${environment.node_version}, ${environment.os}, git ${environment.git_commit?.slice(0, 7) ?? 'n/a'}${environment.git_dirty ? ' (dirty)' : ''}`)
  console.log(`  output      ${options.out}`)
  console.log('splits      maps  failed  reach  unreach   states   samples   data bytes  verified rows')
  for (const { split } of splits) {
    const c = counts[split]
    const bytes = DATA_FILES.reduce((sum, file) => sum + files[split][file].bytes, 0)
    console.log(
      `  ${split.padEnd(9)}${String(c.maps).padStart(5)}${String(c.failed).padStart(8)}${String(c.reachable).padStart(7)}${String(c.unreachable).padStart(9)}${String(c.states).padStart(9)}${String(c.samples).padStart(10)}${formatBytes(bytes).padStart(13)}${String(verification[split].rows_checked).padStart(15)}`,
    )
  }
  console.log(`class balance (expert_action; ${ACTIONS.map((a) => a.name).join(' ')})`)
  for (const b of leakage.balance) {
    const counts = ACTIONS.map((a) => b.action_counts[a.name]).join(' ')
    console.log(
      `  ${`${b.split}/${b.scope}`.padEnd(20)} n=${b.samples}  [${counts}]  diag ${percent(b.diagonal_share)}  |opt| ${b.mean_optimal_actions?.toFixed(3) ?? 'n/a'} (multi ${percent(b.multi_optimal_share)})  |valid| ${b.mean_valid_actions?.toFixed(2) ?? 'n/a'}`,
    )
  }
  console.log('layout distances (min Hamming; pairs ≤ 2; min over 8 symmetries)')
  for (const h of leakage.hamming) {
    console.log(
      `  ${`${h.a}×${h.b}`.padEnd(20)} ${String(h.grid_size).padStart(3)}  pairs ${String(h.pairs).padStart(8)}  min ${String(h.min_distance ?? 'n/a').padStart(4)}  ≤2 ${h.pairs_within_near_duplicate}  sym-min ${h.min_distance_any_symmetry ?? 'n/a'}  sym≤2 ${h.pairs_within_near_duplicate_any_symmetry}`,
    )
  }
  const overlaps = leakage.map_id_overlap.map((o) => `${o.a}∩${o.b}=${o.shared}`).join('  ')
  console.log(`map_id overlap  ${overlaps}`)
  console.log(`same-split duplicate maps  ${leakage.split_duplicates.map((d) => `${d.split}=${d.duplicate_maps}`).join('  ')}`)
  console.log(`sample overlap with train (exact window+goal, train ${leakage.train_unique_observations ?? 'n/a'} unique observations)`)
  for (const o of leakage.sample_overlap) console.log(`  ${o.split.padEnd(9)} ${o.in_train}/${o.samples} = ${percent(o.share, 2)}`)
}

try {
  process.exitCode = main()
} catch (error) {
  console.error('ml:data: failed:', error instanceof Error ? (error.stack ?? error.message) : error)
  process.exitCode = EXIT_FAILURE
}
