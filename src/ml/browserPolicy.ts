import modelUrl from '../../models/policy-mlp-v1.json?url&no-inline'
import type { GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import { search } from '../pathfinding/search'
import type { EpisodeOutcome } from './evalSchema'
import { costToGoField } from './expert'
import { loadPolicyModel } from './mlp'
import { createModelPolicy, type Policy } from './policy'
import { rollout } from './rollout'

/*
 * The learned MLP policy in the live Simulation view (Phase 10-6).
 * The model file is a hashed static asset fetched only when the policy planner is first chosen.
 * Planning = rolling the policy out step by step from the robot's cell with exactly the rules the
 * offline evaluation used (src/ml/rollout.ts, src/ml/evalSchema.ts): the map is static between
 * edits and the policy is deterministic, so this is the route the policy would drive.
 */

export async function loadMlpPolicy(signal?: AbortSignal): Promise<Policy> {
  const response = await fetch(modelUrl, { signal })
  if (!response.ok) throw new Error(`Could not load the policy model (HTTP ${response.status})`)
  return createModelPolicy('mlp', loadPolicyModel(await response.json()))
}

export interface PolicyPlan {
  /** Cells the policy visits, origin first. On `loop` the last cell is the revisited one. */
  readonly path: GridCell[]
  readonly outcome: EpisodeOutcome
  readonly moves: number
  /** A* optimal cost (cells) from the same origin, for comparison; null when no path exists. */
  readonly referenceCost: number | null
}

/** Rolls `policy` out from `origin` to `goal`. The goal must be a free cell. */
export function planWithPolicy(map: GridMap, origin: GridCell, goal: GridCell, policy: Policy): PolicyPlan {
  const reference = search(map, origin, goal, { algorithm: 'astar' })
  const optimalSteps = reference.path ? reference.path.length - 1 : null
  const result = rollout(map, origin, goal, policy, { optimalSteps, field: costToGoField(map, goal) })
  return { path: [...result.path], outcome: result.outcome, moves: result.steps, referenceCost: reference.cost }
}
