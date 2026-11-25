/*
 * Episode-level policy evaluation CLI (Phase 10-4):
 *   npm run ml:eval -- --split val [--out ml/eval/val] [--dataset data/ml/ml-v1] [--force]
 *
 * Regenerates every episode of the split from its seed (verifying map_id, start, goal, reachability
 * and the A* cost against episodes.csv), runs the five policies of src/ml/evaluation.ts on each one
 * and writes
 *   <out>/episodes-<policy>.csv   PolicyEpisodeRecord rows (contract column order)
 *   <out>/decision-times.csv      raw per-decision wall times (ms) of the timed policies
 *   <out>/summary.json            per-policy aggregates by grid size × density, provenance
 *
 * Only `val` may be evaluated in this phase; test / test_ood are refused unless `--final` is given.
 * Before the episodes, a self-check reproduces the val step-level masked accuracies of greedy /
 * logreg / mlp from ml/reports/summary.json with the TypeScript policies on the stored features,
 * and the parity fixtures with the TypeScript forward pass; any mismatch aborts the run.
 *
 * Timing: decisions (observe + mask + act) are timed with performance.now() after an explicit,
 * discarded warm-up pass over the first WARMUP_EPISODES episodes. Timing fields and wall-clock
 * metadata are the only non-deterministic outputs.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { parseCsv } from '../src/benchmark/export'
import { generateMap } from '../src/benchmark/mapGenerator'
import { bytesToGoals, EPISODE_COLUMNS, ML_CELL_SIZE_M } from '../src/ml/dataset'
import { EVAL_SCHEMA_VERSION, type PolicyId } from '../src/ml/evalSchema'
import {
  createSharedPolicies,
  evaluateEpisode,
  groupResults,
  independenceReference,
  POLICY_EPISODE_COLUMNS,
  POLICY_ORDER,
  policyRecordsToCsv,
  summarizeGroup,
  type EvalEpisode,
  type PolicyEpisodeResult,
} from '../src/ml/evaluation'
import { expertTrajectory } from '../src/ml/expert'
import { windowActionMask, type Observation } from '../src/ml/features'
import { loadPolicyModel, predictProba, type LoadedPolicyModel } from '../src/ml/mlp'
import type { ParityFixture } from '../src/ml/modelFormat'
import { GREEDY_TIE_EPS, RANDOM_POLICY_BASE_SEED, type Policy } from '../src/ml/policy'
import { GOAL_FEATURES, ML_SCHEMA_VERSION, WINDOW_CELLS, FEATURE_VERSION, type SplitName } from '../src/ml/schema'
import { mapId, snapshotMap } from '../src/telemetry/mapSnapshot'
import { AUTO_DRIVE_DT_S } from '../src/telemetry/schema'
import { toCsv, toStrictJson } from '../src/telemetry/export'
import { ROBOT_LIMITS } from '../src/simulation/motion'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_DATASET = path.join('data', 'ml', 'ml-v1')
const REPORTS_SUMMARY = path.join('ml', 'reports', 'summary.json')
const MODELS = { mlp: path.join('models', 'policy-mlp-v1.json'), logreg: path.join('models', 'policy-logreg-v1.json') } as const
const PARITY_TOLERANCE = 1e-6
/** Episodes run once, untimed and discarded, before the timed pass (JIT warm-up). */
const WARMUP_EPISODES = 50
const EVALUABLE_SPLITS: readonly SplitName[] = ['val', 'test', 'test_ood']
const FINAL_ONLY_SPLITS: readonly SplitName[] = ['test', 'test_ood']
const EXIT_FAILURE = 1
const EXIT_USAGE = 2

const USAGE = `Usage: npm run ml:eval -- --split val [options]
  --split <name>     split to evaluate (val; test / test_ood only with --final)
  --out <dir>        output directory (default ml/eval/<split>)
  --dataset <dir>    dataset directory (default ${DEFAULT_DATASET.split(path.sep).join('/')})
  --force            overwrite an existing output directory
  --final            allow test / test_ood (the one-time final evaluation; not for model selection)`

class UsageError extends Error {}

interface CliOptions {
  split: SplitName
  out: string
  dataset: string
  force: boolean
  final: boolean
}

function parseArgs(argv: readonly string[]): CliOptions {
  let split: string | null = null
  let out: string | null = null
  let dataset = DEFAULT_DATASET
  let force = false
  let final = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (next === undefined || next.startsWith('--')) throw new UsageError(`${arg} needs a value`)
      return next
    }
    switch (arg) {
      case '--split':
        split = value()
        break
      case '--out':
        out = value()
        break
      case '--dataset':
        dataset = value()
        break
      case '--force':
        force = true
        break
      case '--final':
        final = true
        break
      default:
        throw new UsageError(`unknown argument "${arg}"`)
    }
  }
  if (split === null) throw new UsageError('--split is required')
  if (!EVALUABLE_SPLITS.includes(split as SplitName)) throw new UsageError(`--split must be one of ${EVALUABLE_SPLITS.join(', ')} (train is in-sample)`)
  if (FINAL_ONLY_SPLITS.includes(split as SplitName) && !final) {
    throw new UsageError(`refusing to evaluate "${split}": test splits are evaluated once, at the end, with --final`)
  }
  return {
    split: split as SplitName,
    out: path.resolve(REPO_ROOT, out ?? path.join('ml', 'eval', split)),
    dataset: path.resolve(REPO_ROOT, dataset),
    force,
    final,
  }
}

function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

function collectEnvironment() {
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

function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function displayPath(p: string): string {
  return path.relative(REPO_ROOT, p).split(path.sep).join('/')
}

function readChecked(file: string, expectedSha: string | undefined): Buffer {
  const bytes = readFileSync(file)
  if (expectedSha !== undefined && sha256(bytes) !== expectedSha) throw new Error(`${displayPath(file)}: SHA-256 differs from the dataset manifest`)
  return bytes
}

// ---------------------------------------------------------------------------------------------
// Inputs.

interface Manifest {
  dataset_id: string
  feature_version: string
  ml_schema_version: string
  cell_size_m: number
  files: Record<string, Record<string, { bytes: number; sha256: string }>>
  counts: Record<string, { maps: number; samples: number }>
}

interface ReportCandidate {
  name: string
  val_masked: { n: number; optimal_accuracy: number; expert_accuracy: number }
}

interface ReportsSummary {
  dataset_id: string
  manifest_sha256: string
  exports: Record<string, { candidate: string; sha256: string; parity_max_abs_diff: number }>
  candidates: ReportCandidate[]
}

function loadEpisodes(dir: string, split: SplitName, manifest: Manifest): EvalEpisode[] {
  const text = readChecked(path.join(dir, 'episodes.csv'), manifest.files[split]?.['episodes.csv']?.sha256).toString('utf-8')
  const rows = parseCsv(text)
  if (rows[0]?.join(',') !== EPISODE_COLUMNS.join(',')) throw new Error('episodes.csv: header differs from EPISODE_COLUMNS')
  const col = (name: (typeof EPISODE_COLUMNS)[number]) => EPISODE_COLUMNS.indexOf(name)
  const episodes: EvalEpisode[] = []
  for (const [i, row] of rows.slice(1).entries()) {
    const where = `episodes.csv row ${i + 1}`
    if (row[col('generation_status')] !== 'ok') throw new Error(`${where}: generation_status is not ok (not expected in ml-v1)`)
    const seed = Number(row[col('map_seed')])
    const size = Number(row[col('grid_size')])
    const density = Number(row[col('obstacle_density')])
    const g = generateMap({ size, cellSizeM: ML_CELL_SIZE_M, density, seed })
    if (g.status !== 'ok') throw new Error(`${where}: map regeneration failed: ${g.reason}`)
    const id = mapId(snapshotMap(g.map))
    if (id !== row[col('map_id')]) throw new Error(`${where}: regenerated map_id ${id} ≠ ${row[col('map_id')]}`)
    const same = (a: number, name: (typeof EPISODE_COLUMNS)[number]) => String(a) === row[col(name)]
    if (!same(g.start.col, 'start_col') || !same(g.start.row, 'start_row') || !same(g.goal.col, 'goal_col') || !same(g.goal.row, 'goal_row')) {
      throw new Error(`${where}: regenerated start/goal differ`)
    }
    const expert = expertTrajectory(g.map, g.start, g.goal)
    const reachable = expert.termination === 'found'
    if (String(reachable) !== row[col('reachable')]) throw new Error(`${where}: reachability differs`)
    if (reachable && (String(expert.cost) !== row[col('optimal_cost')] || String(expert.path.length) !== row[col('path_cells')])) {
      throw new Error(`${where}: A* cost / path length differ from episodes.csv`)
    }
    episodes.push({
      split,
      mapSeed: seed,
      mapId: id,
      gridSize: size,
      obstacleDensity: density,
      map: g.map,
      start: g.start,
      goal: g.goal,
      expertPath: reachable ? expert.path : null,
      optimalCost: reachable ? expert.cost : null,
    })
  }
  if (episodes.length !== manifest.counts[split]?.maps) throw new Error(`episodes.csv: ${episodes.length} rows, manifest says ${manifest.counts[split]?.maps}`)
  return episodes
}

// ---------------------------------------------------------------------------------------------
// Self-checks (always on val: the only split with reported step metrics).

function parityCheck(model: LoadedPolicyModel, parityFile: string): { rows: number; max_abs_diff: number } {
  const fixture = JSON.parse(readFileSync(parityFile, 'utf-8')) as ParityFixture
  if (fixture.model_id !== model.modelId) throw new Error(`${displayPath(parityFile)}: model_id ${fixture.model_id} ≠ ${model.modelId}`)
  let max = 0
  fixture.inputs.forEach((x, i) => predictProba(model, x).forEach((p, a) => (max = Math.max(max, Math.abs(p - fixture.probabilities[i][a])))))
  if (!(max <= PARITY_TOLERANCE)) throw new Error(`${displayPath(parityFile)}: parity max abs diff ${max} > ${PARITY_TOLERANCE}`)
  return { rows: fixture.inputs.length, max_abs_diff: max }
}

interface StepCheck {
  policy: PolicyId
  report_candidate: string
  n: number
  optimal_hits: number
  expert_hits: number
  ts_optimal_accuracy: number
  ts_expert_accuracy: number
  python_optimal_accuracy: number
  python_expert_accuracy: number
  equal: boolean
}

function stepAccuracyCheck(datasetDir: string, manifest: Manifest, reports: ReportsSummary, policies: Record<'greedy' | 'logreg' | 'mlp', Policy>, candidates: Record<'greedy' | 'logreg' | 'mlp', string>): StepCheck[] {
  const dir = path.join(datasetDir, 'val')
  const files = manifest.files.val
  const windows = new Uint8Array(readChecked(path.join(dir, 'windows.u8'), files['windows.u8'].sha256))
  const goals = bytesToGoals(new Uint8Array(readChecked(path.join(dir, 'goal.f32'), files['goal.f32'].sha256)))
  const lines = readChecked(path.join(dir, 'samples.csv'), files['samples.csv'].sha256).toString('utf-8').split('\n')
  if (lines.at(-1) === '') lines.pop()
  const header = lines[0].split(',')
  const at = (name: string) => header.indexOf(name)
  const [cExpert, cOptimal, cValid, cSym] = [at('expert_action'), at('optimal_mask'), at('valid_mask'), at('symmetry')]
  const n = lines.length - 1
  if (n !== manifest.counts.val.samples || windows.length !== n * WINDOW_CELLS || goals.length !== n * GOAL_FEATURES) throw new Error('val sample blocks disagree with the manifest')
  const ids = ['greedy', 'logreg', 'mlp'] as const
  const hits = Object.fromEntries(ids.map((id) => [id, { optimal: 0, expert: 0 }])) as Record<(typeof ids)[number], { optimal: number; expert: number }>
  for (let i = 0; i < n; i++) {
    const f = lines[i + 1].split(',')
    if (f[cSym] !== '0') throw new Error('val is expected to be unaugmented')
    const observation: Observation = { window: windows.subarray(i * WINDOW_CELLS, (i + 1) * WINDOW_CELLS), goal: goals.subarray(i * GOAL_FEATURES, (i + 1) * GOAL_FEATURES) }
    const validMask = windowActionMask(observation.window)
    if (validMask !== Number(f[cValid])) throw new Error(`val row ${i}: window mask ≠ valid_mask`)
    const optimalMask = Number(f[cOptimal])
    const expertAction = Number(f[cExpert])
    for (const id of ids) {
      // cell is unused by these policies (local observation only).
      const a = policies[id].act({ observation, validMask, cell: { col: -1, row: -1 } })
      if ((optimalMask & (1 << a)) !== 0) hits[id].optimal++
      if (a === expertAction) hits[id].expert++
    }
  }
  return ids.map((id) => {
    const report = reports.candidates.find((c) => c.name === candidates[id])
    if (report === undefined) throw new Error(`ml/reports/summary.json has no candidate ${candidates[id]}`)
    const tsOpt = hits[id].optimal / n
    const tsExp = hits[id].expert / n
    return {
      policy: id,
      report_candidate: candidates[id],
      n,
      optimal_hits: hits[id].optimal,
      expert_hits: hits[id].expert,
      ts_optimal_accuracy: tsOpt,
      ts_expert_accuracy: tsExp,
      python_optimal_accuracy: report.val_masked.optimal_accuracy,
      python_expert_accuracy: report.val_masked.expert_accuracy,
      equal: report.val_masked.n === n && tsOpt === report.val_masked.optimal_accuracy && tsExp === report.val_masked.expert_accuracy,
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Output.

function pct(x: number | null, digits = 1): string {
  return x === null ? 'n/a' : `${(x * 100).toFixed(digits)}%`
}

function num(x: number | null, digits = 3): string {
  return x === null ? 'n/a' : x.toFixed(digits)
}

function main(): number {
  let options: CliOptions
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`ml:eval: ${error.message}\n\n${USAGE}`)
      return EXIT_USAGE
    }
    throw error
  }
  if (existsSync(options.out) && !options.force) {
    console.error(`ml:eval: output directory already exists: ${options.out}\n         use --force to overwrite or --out to choose another`)
    return EXIT_USAGE
  }
  const startedAt = new Date().toISOString()
  const wallStart = performance.now()
  const environment = collectEnvironment()
  console.log(`ml:eval: split ${options.split}${options.final ? ' (FINAL)' : ''} → ${displayPath(options.out)}`)
  if (environment.git_dirty) console.log('ml:eval: note: the working tree has uncommitted changes (git_dirty = true)')

  const manifestBytes = readFileSync(path.join(options.dataset, 'manifest.json'))
  const manifest = JSON.parse(manifestBytes.toString('utf-8')) as Manifest
  if (manifest.feature_version !== FEATURE_VERSION) throw new Error(`dataset feature_version ${manifest.feature_version} ≠ ${FEATURE_VERSION}`)
  if (manifest.cell_size_m !== ML_CELL_SIZE_M) throw new Error('dataset cell size differs from ML_CELL_SIZE_M')
  const manifestSha = sha256(manifestBytes)
  const reports = JSON.parse(readFileSync(path.join(REPO_ROOT, REPORTS_SUMMARY), 'utf-8')) as ReportsSummary
  if (reports.manifest_sha256 !== manifestSha) throw new Error(`${REPORTS_SUMMARY} was trained on a different dataset manifest`)

  // Models: load, hash, compare with the training export record, parity.
  const modelInfo = {} as Record<'mlp' | 'logreg', { file: string; model_id: string; candidate: string; sha256: string; sha256_matches_training_export: boolean; parity: { rows: number; max_abs_diff: number } }>
  const loaded = {} as Record<'mlp' | 'logreg', LoadedPolicyModel>
  for (const key of ['mlp', 'logreg'] as const) {
    const file = path.join(REPO_ROOT, MODELS[key])
    const bytes = readFileSync(file)
    const model = loadPolicyModel(JSON.parse(bytes.toString('utf-8')))
    const digest = sha256(bytes)
    const exported = reports.exports[model.modelId]
    const parity = parityCheck(model, file.replace(/\.json$/, '.parity.json'))
    loaded[key] = model
    modelInfo[key] = {
      file: displayPath(file),
      model_id: model.modelId,
      candidate: String(model.source.training.candidate),
      sha256: digest,
      sha256_matches_training_export: exported?.sha256 === digest,
      parity,
    }
    if (!modelInfo[key].sha256_matches_training_export) throw new Error(`${displayPath(file)}: SHA-256 differs from ${REPORTS_SUMMARY} exports`)
  }
  const shared = createSharedPolicies(loaded)
  const candidates = { greedy: 'greedy', logreg: modelInfo.logreg.candidate, mlp: modelInfo.mlp.candidate }

  const checkStart = performance.now()
  const stepChecks = stepAccuracyCheck(options.dataset, manifest, reports, shared, candidates)
  const checkMs = performance.now() - checkStart
  console.log('self-check: val step-level masked accuracy, TypeScript policies vs ml/reports (Python)')
  for (const c of stepChecks) {
    console.log(`  ${c.policy.padEnd(7)} optimal ${c.optimal_hits}/${c.n} = ${c.ts_optimal_accuracy} (python ${c.python_optimal_accuracy})  expert ${c.ts_expert_accuracy} (python ${c.python_expert_accuracy})  ${c.equal ? 'EQUAL' : 'MISMATCH'}`)
  }
  for (const key of ['mlp', 'logreg'] as const) console.log(`  parity ${modelInfo[key].model_id}: max abs diff ${modelInfo[key].parity.max_abs_diff} over ${modelInfo[key].parity.rows} rows`)
  if (stepChecks.some((c) => !c.equal)) {
    console.error('ml:eval: self-check failed — the TypeScript policies do not reproduce the Python step metrics')
    return EXIT_FAILURE
  }

  const loadStart = performance.now()
  const episodes = loadEpisodes(path.join(options.dataset, options.split), options.split, manifest)
  const loadMs = performance.now() - loadStart
  console.log(`episodes: ${episodes.length} (${episodes.filter((e) => e.expertPath !== null).length} reachable), regenerated and verified in ${(loadMs / 1000).toFixed(1)} s`)

  const warmStart = performance.now()
  for (const ep of episodes.slice(0, WARMUP_EPISODES)) evaluateEpisode(ep, shared, { clock: () => performance.now() })
  const warmMs = performance.now() - warmStart

  const runStart = performance.now()
  const results = new Map<PolicyId, PolicyEpisodeResult[]>(POLICY_ORDER.map((id) => [id, []]))
  for (const ep of episodes) for (const r of evaluateEpisode(ep, shared, { clock: () => performance.now() })) results.get(r.record.policy)!.push(r)
  const runMs = performance.now() - runStart

  // Write.
  mkdirSync(options.out, { recursive: true })
  for (const id of POLICY_ORDER) rmSync(path.join(options.out, `episodes-${id}.csv`), { force: true })
  for (const f of ['summary.json', 'decision-times.csv']) rmSync(path.join(options.out, f), { force: true })
  const fileHashes: Record<string, { bytes: number; sha256: string; rows: number }> = {}
  for (const id of POLICY_ORDER) {
    const records = results.get(id)!.map((r) => r.record)
    const csv = policyRecordsToCsv(records)
    const name = `episodes-${id}.csv`
    writeFileSync(path.join(options.out, name), csv, 'utf-8')
    const reread = parseCsv(readFileSync(path.join(options.out, name), 'utf-8'))
    if (reread[0].join(',') !== POLICY_EPISODE_COLUMNS.join(',') || reread.length - 1 !== episodes.length) throw new Error(`${name}: re-read check failed`)
    fileHashes[name] = { bytes: Buffer.byteLength(csv), sha256: sha256(csv), rows: records.length }
  }
  const timeRows = POLICY_ORDER.flatMap((id) => results.get(id)!.flatMap((r) => r.decisionMs.map((ms, step) => ({ policy: id, map_seed: r.record.map_seed, step, ms }))))
  writeFileSync(path.join(options.out, 'decision-times.csv'), toCsv(timeRows, ['policy', 'map_seed', 'step', 'ms']), 'utf-8')

  const reportAccuracy = (id: PolicyId): number | null => stepChecks.find((c) => c.policy === id)?.python_optimal_accuracy ?? null
  const policies = Object.fromEntries(
    POLICY_ORDER.map((id) => {
      const rs = results.get(id)!
      const acc = reportAccuracy(id)
      return [
        id,
        {
          model_id: rs[0]?.record.model_id ?? null,
          expert_path_step_optimal_accuracy_val: acc,
          groups: Object.fromEntries(
            groupResults(rs).map(([key, group]) => [
              key,
              {
                ...summarizeGroup(group),
                independence_reference_success: acc === null ? null : independenceReference(group, acc),
              },
            ]),
          ),
        },
      ]
    }),
  )
  const finishedAt = new Date().toISOString()
  const summary = {
    eval_schema_version: EVAL_SCHEMA_VERSION,
    ml_schema_version: ML_SCHEMA_VERSION,
    feature_version: FEATURE_VERSION,
    split: options.split,
    final: options.final,
    dataset: { id: manifest.dataset_id, dir: displayPath(options.dataset), manifest_sha256: manifestSha },
    models: modelInfo,
    protocol: {
      policies: POLICY_ORDER,
      step_budget: 'stepBudget(optimal_steps) = 3 × optimal_steps + 10 (evalSchema.ts)',
      unreachable_episodes:
        'expert_astar: not_attempted. Other policies run with stepBudget(max(|dCol|, |dRow|)) (fewest moves on an obstacle-free grid) and can never succeed; excluded from success rates, counted in outcomes_unreachable.',
      loop_rule: 'second visit of any cell (start included) ends deterministic policies as loop; random_valid is exempt',
      greedy: `port of ml/train_policy.py reconstruct_goal / greedy_scores, ties within ${GREEDY_TIE_EPS} → lowest action index`,
      learned: 'argmax of logits over the window valid-action mask, ties → lowest action index',
      random_valid: `uniform over valid actions, mulberry32 seeded with deriveSeed(${RANDOM_POLICY_BASE_SEED}, map_seed)`,
      drive: `followPath + ROBOT_LIMITS ${JSON.stringify(ROBOT_LIMITS)}, dt = ${AUTO_DRIVE_DT_S} s, start heading 0; driven_distance_m only for successes, expert_driven_distance_m for every reachable episode`,
      decision_timing: `performance.now() around observe + mask + act, per decision; explicit discarded warm-up over the first ${WARMUP_EPISODES} episodes; expert not timed. Pooled over decisions in each group.`,
      on_policy_optimal_rate: 'Σ optimal_moves / Σ steps over reachable episodes: optimal-action rate on the states the policy actually visits (optimal set from the cost-to-go field of the goal)',
      independence_reference_success:
        'REFERENCE ONLY, not a result: mean over reachable episodes of acc^optimal_steps with acc = val expert-path masked optimal accuracy from ml/reports, i.e. success predicted if every move were independently optimal with that probability',
    },
    step_accuracy_self_check: stepChecks,
    counts: {
      episodes: episodes.length,
      reachable: episodes.filter((e) => e.expertPath !== null).length,
      unreachable: episodes.filter((e) => e.expertPath === null).length,
    },
    files: fileHashes,
    policies,
    environment,
    started_at: startedAt,
    finished_at: finishedAt,
    wall_ms: {
      self_check: Math.round(checkMs),
      regenerate_and_verify: Math.round(loadMs),
      warmup: Math.round(warmMs),
      evaluation: Math.round(runMs),
      total: Math.round(performance.now() - wallStart),
    },
  }
  writeFileSync(path.join(options.out, 'summary.json'), toStrictJson(summary) + '\n', 'utf-8')

  // Console table (overall).
  console.log(`\npolicy        success (reachable)            arrived/loop/step_limit/no_valid   cost ratio med/p90/max   on-policy opt   recovery   decision ms med/p95`)
  for (const id of POLICY_ORDER) {
    const g = policies[id].groups.all
    const o = g.outcomes_reachable
    console.log(
      `${id.padEnd(13)} ${`${g.success.k}/${g.success.n} ${pct(g.success.rate)} [${pct(g.success.wilson_low)}, ${pct(g.success.wilson_high)}]`.padEnd(30)} ` +
        `${`${o.arrived}/${o.loop}/${o.step_limit}/${o.no_valid_action}`.padEnd(34)} ` +
        `${`${num(g.cost_ratio.median)}/${num(g.cost_ratio.p90)}/${num(g.cost_ratio.max)}`.padEnd(24)} ` +
        `${pct(g.on_policy_optimal_rate.rate, 2).padEnd(15)} ${pct(g.recovery.share).padEnd(10)} ` +
        `${num(g.decision_ms.median, 4)}/${num(g.decision_ms.p95, 4)}`,
    )
  }
  const mlpAll = policies.mlp.groups.all
  console.log(`\nmlp independence reference (acc^optimal_steps, NOT a result): ${pct(mlpAll.independence_reference_success)} vs observed ${pct(mlpAll.success.rate)}`)
  console.log(`done in ${((performance.now() - wallStart) / 1000).toFixed(1)} s (evaluation ${(runMs / 1000).toFixed(1)} s)`)
  return 0
}

process.exitCode = main()
