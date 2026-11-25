import type { GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import { wilsonInterval } from '../benchmark/aggregate'
import { quantile } from '../benchmark/stats'
import { toCsv } from '../telemetry/export'
import type { EpisodeEndReason, PolicyEpisodeRecord, PolicyId } from './evalSchema'
import { costToGoField } from './expert'
import type { LoadedPolicyModel } from './mlp'
import { createExpertPolicy, createGreedyPolicy, createModelPolicy, createRandomValidPolicy, randomPolicySeed, type Policy } from './policy'
import { driveCellPath, rollout } from './rollout'
import type { SplitName } from './schema'

/*
 * Episode-level evaluation (Phase 10-4): runs every policy on one episode and builds the
 * PolicyEpisodeRecord rows, then aggregates them per policy and per (grid size, density) group.
 * Everything here is deterministic except the decision timings (wall clock, passed in as `clock`).
 *
 * Choices not fixed by evalSchema.ts (documented in the CLI summary too):
 * - unreachable goal: expert_astar is `not_attempted`; the other policies still run with the
 *   budget of rollout.unreachableStepBudget() and can never succeed;
 * - expert_driven_distance_m is filled for every reachable episode (identical for all policies),
 *   null when unreachable; driven_distance_m only on success.
 */

export const POLICY_ORDER: readonly PolicyId[] = ['expert_astar', 'greedy', 'random_valid', 'logreg', 'mlp']

/** PolicyEpisodeRecord fields in contract order. */
export const POLICY_EPISODE_COLUMNS: readonly (keyof PolicyEpisodeRecord)[] = [
  'split',
  'policy',
  'model_id',
  'map_seed',
  'map_id',
  'grid_size',
  'obstacle_density',
  'reachable',
  'end_reason',
  'success',
  'steps',
  'optimal_steps',
  'path_cost',
  'optimal_cost',
  'cost_ratio',
  'driven_distance_m',
  'expert_driven_distance_m',
  'optimal_moves',
  'first_suboptimal_step',
  'decision_ms_median',
  'decision_ms_p95',
]

export const END_REASONS: readonly EpisodeEndReason[] = ['arrived', 'loop', 'step_limit', 'no_valid_action', 'not_attempted']

export interface EvalEpisode {
  readonly split: SplitName
  readonly mapSeed: number
  readonly mapId: string
  readonly gridSize: number
  readonly obstacleDensity: number
  readonly map: GridMap
  readonly start: GridCell
  readonly goal: GridCell
  /** A* path start → goal, or null when the goal is unreachable. */
  readonly expertPath: readonly GridCell[] | null
  readonly optimalCost: number | null
}

export interface EvalModels {
  readonly mlp: LoadedPolicyModel
  readonly logreg: LoadedPolicyModel
}

export interface PolicyEpisodeResult {
  readonly record: PolicyEpisodeRecord
  /** Raw decision times of this episode (ms); empty for the expert. */
  readonly decisionMs: readonly number[]
}

/** Stateless policies can be shared across episodes; random_valid and the expert are per episode. */
export function createSharedPolicies(models: EvalModels): { greedy: Policy; logreg: Policy; mlp: Policy } {
  return { greedy: createGreedyPolicy(), logreg: createModelPolicy('logreg', models.logreg), mlp: createModelPolicy('mlp', models.mlp) }
}

function policiesFor(episode: EvalEpisode, shared: ReturnType<typeof createSharedPolicies>, id: PolicyId): Policy | null {
  switch (id) {
    case 'expert_astar':
      return episode.expertPath === null ? null : createExpertPolicy(episode.map.spec.cols, episode.expertPath)
    case 'random_valid':
      return createRandomValidPolicy(randomPolicySeed(episode.mapSeed))
    default:
      return shared[id]
  }
}

/** Runs the given policies (default all, POLICY_ORDER) on one episode. */
export function evaluateEpisode(
  episode: EvalEpisode,
  shared: ReturnType<typeof createSharedPolicies>,
  options: { readonly clock?: () => number; readonly policies?: readonly PolicyId[] } = {},
): PolicyEpisodeResult[] {
  const reachable = episode.expertPath !== null
  if (reachable !== (episode.optimalCost !== null)) throw new Error(`episode ${episode.mapSeed}: expertPath and optimalCost disagree`)
  const optimalSteps = episode.expertPath === null ? null : episode.expertPath.length - 1
  const field = costToGoField(episode.map, episode.goal)
  const expertDriven = episode.expertPath === null ? null : driveCellPath(episode.map.spec, episode.expertPath).distanceM
  const base = {
    split: episode.split,
    map_seed: episode.mapSeed,
    map_id: episode.mapId,
    grid_size: episode.gridSize,
    obstacle_density: episode.obstacleDensity,
    reachable,
    optimal_steps: optimalSteps,
    optimal_cost: episode.optimalCost,
    expert_driven_distance_m: expertDriven,
  }
  const results: PolicyEpisodeResult[] = []
  for (const id of options.policies ?? POLICY_ORDER) {
    const policy = policiesFor(episode, shared, id)
    if (policy === null) {
      results.push({
        record: {
          ...base,
          policy: id,
          model_id: null,
          end_reason: 'not_attempted',
          success: false,
          steps: 0,
          path_cost: 0,
          cost_ratio: null,
          driven_distance_m: null,
          optimal_moves: 0,
          first_suboptimal_step: null,
          decision_ms_median: null,
          decision_ms_p95: null,
        },
        decisionMs: [],
      })
      continue
    }
    const timed = id !== 'expert_astar' && options.clock !== undefined
    const run = rollout(episode.map, episode.start, episode.goal, policy, { optimalSteps, field, clock: timed ? options.clock : undefined })
    const success = run.outcome === 'arrived'
    if (success && !reachable) throw new Error(`episode ${episode.mapSeed}: ${id} arrived on an unreachable goal`)
    const times = run.decisionMs
    results.push({
      record: {
        ...base,
        policy: id,
        model_id: policy.modelId,
        end_reason: run.outcome,
        success,
        steps: run.steps,
        path_cost: run.pathCost,
        cost_ratio: success && episode.optimalCost !== null ? run.pathCost / episode.optimalCost : null,
        driven_distance_m: success ? driveCellPath(episode.map.spec, run.path).distanceM : null,
        optimal_moves: run.optimalMoves,
        first_suboptimal_step: run.firstSuboptimalStep,
        decision_ms_median: times.length > 0 ? quantile(times, 0.5) : null,
        decision_ms_p95: times.length > 0 ? quantile(times, 0.95) : null,
      },
      decisionMs: times,
    })
  }
  return results
}

export function policyRecordsToCsv(records: readonly PolicyEpisodeRecord[]): string {
  return toCsv(records, POLICY_EPISODE_COLUMNS)
}

// ---------------------------------------------------------------------------------------------
// Aggregation.

export interface Spread {
  readonly n: number
  readonly median: number | null
  readonly p90: number | null
  readonly max: number | null
}

function spread(values: readonly number[]): Spread {
  if (values.length === 0) return { n: 0, median: null, p90: null, max: null }
  return { n: values.length, median: quantile(values, 0.5), p90: quantile(values, 0.9), max: Math.max(...values) }
}

function countReasons(records: readonly PolicyEpisodeRecord[]): Record<EpisodeEndReason, number> {
  const counts = Object.fromEntries(END_REASONS.map((r) => [r, 0])) as Record<EpisodeEndReason, number>
  for (const r of records) counts[r.end_reason]++
  return counts
}

export interface GroupSummary {
  readonly episodes: number
  readonly reachable: number
  readonly unreachable: number
  /** Success over reachable episodes, with a 95 % Wilson interval. */
  readonly success: { readonly k: number; readonly n: number; readonly rate: number | null; readonly wilson_low: number | null; readonly wilson_high: number | null }
  readonly outcomes_reachable: Record<EpisodeEndReason, number>
  readonly outcomes_unreachable: Record<EpisodeEndReason, number>
  /** path_cost / optimal_cost on successes. */
  readonly cost_ratio: Spread
  /** driven_distance_m / expert_driven_distance_m on successes. */
  readonly driven_distance_ratio: Spread
  /** Σ optimal_moves / Σ steps over reachable episodes (accuracy on the states the policy visits). */
  readonly on_policy_optimal_rate: { readonly optimal_moves: number; readonly steps: number; readonly rate: number | null }
  /** Successful episodes that contained ≥ 1 suboptimal move (the policy recovered). */
  readonly recovery: { readonly successes_with_suboptimal_move: number; readonly successes: number; readonly share: number | null }
  /** first_suboptimal_step over reachable episodes that have one. */
  readonly first_suboptimal_step: Spread & { readonly reachable_without_suboptimal: number; readonly at_step_0: number }
  /** Pooled raw decision times (ms) of the group; null for the expert. */
  readonly decision_ms: { readonly n: number; readonly median: number | null; readonly p95: number | null }
}

export function summarizeGroup(results: readonly PolicyEpisodeResult[]): GroupSummary {
  const records = results.map((r) => r.record)
  const reachable = records.filter((r) => r.reachable)
  const successes = reachable.filter((r) => r.success)
  const k = successes.length
  const n = reachable.length
  const { low, high } = wilsonInterval(k, n)
  const optimalMoves = reachable.reduce((s, r) => s + r.optimal_moves, 0)
  const steps = reachable.reduce((s, r) => s + r.steps, 0)
  const withSuboptimal = reachable.filter((r) => r.first_suboptimal_step !== null)
  const recovered = successes.filter((r) => r.first_suboptimal_step !== null).length
  const times = results.flatMap((r) => r.decisionMs)
  return {
    episodes: records.length,
    reachable: n,
    unreachable: records.length - n,
    success: { k, n, rate: n === 0 ? null : k / n, wilson_low: low, wilson_high: high },
    outcomes_reachable: countReasons(reachable),
    outcomes_unreachable: countReasons(records.filter((r) => !r.reachable)),
    cost_ratio: spread(successes.map((r) => r.cost_ratio as number)),
    driven_distance_ratio: spread(successes.map((r) => (r.driven_distance_m as number) / (r.expert_driven_distance_m as number))),
    on_policy_optimal_rate: { optimal_moves: optimalMoves, steps, rate: steps === 0 ? null : optimalMoves / steps },
    recovery: { successes_with_suboptimal_move: recovered, successes: k, share: k === 0 ? null : recovered / k },
    first_suboptimal_step: {
      ...spread(withSuboptimal.map((r) => r.first_suboptimal_step as number)),
      reachable_without_suboptimal: n - withSuboptimal.length,
      at_step_0: withSuboptimal.filter((r) => r.first_suboptimal_step === 0).length,
    },
    decision_ms: { n: times.length, median: times.length > 0 ? quantile(times, 0.5) : null, p95: times.length > 0 ? quantile(times, 0.95) : null },
  }
}

/**
 * Reference only, NOT a result: the success rate predicted if every move were independently
 * optimal with probability `stepAccuracy` (expert-path val accuracy), i.e. mean over reachable
 * episodes of stepAccuracy^optimal_steps.
 */
export function independenceReference(results: readonly PolicyEpisodeResult[], stepAccuracy: number): number | null {
  const reachable = results.map((r) => r.record).filter((r) => r.reachable)
  if (reachable.length === 0) return null
  return reachable.reduce((s, r) => s + stepAccuracy ** (r.optimal_steps as number), 0) / reachable.length
}

/** Group key → filter, in a fixed order: all, by grid size, by density, by size × density. */
export function groupResults(results: readonly PolicyEpisodeResult[]): [string, PolicyEpisodeResult[]][] {
  const sizes = [...new Set(results.map((r) => r.record.grid_size))].sort((a, b) => a - b)
  const densities = [...new Set(results.map((r) => r.record.obstacle_density))].sort((a, b) => a - b)
  const groups: [string, PolicyEpisodeResult[]][] = [['all', [...results]]]
  for (const s of sizes) groups.push([`grid_size=${s}`, results.filter((r) => r.record.grid_size === s)])
  for (const d of densities) groups.push([`obstacle_density=${d}`, results.filter((r) => r.record.obstacle_density === d)])
  for (const s of sizes) {
    for (const d of densities) {
      groups.push([`grid_size=${s},obstacle_density=${d}`, results.filter((r) => r.record.grid_size === s && r.record.obstacle_density === d)])
    }
  }
  return groups
}
