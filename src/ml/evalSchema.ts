import type { SplitName } from './schema'

/*
 * Episode-level policy evaluation contract (Phase 10-4). Owned by the orchestrator.
 * See docs/ML_DESIGN.md §6.
 *
 * A rollout starts on the episode's start cell. Each step: observe (features.ts) → choose an
 * action → move to the neighbour cell. Actions are always restricted to the valid-action mask
 * computed from the local window (masking uses only local information).
 *
 * Termination, checked in this order after every move:
 *   arrived          the goal cell is reached.
 *   loop             a cell is visited for the second time. The policy is deterministic and
 *                    memoryless and the map is static, so the same cell gives the same observation
 *                    and the same action: a revisit can never be escaped. (The random-valid lower
 *                    bound policy is stochastic, so for it a revisit is NOT terminal — it ends only by
 *                    arrived / step_limit / no_valid_action.)
 *   step_limit       more than stepBudget(optimal_steps) moves were made.
 *   no_valid_action  the valid-action mask is empty (checked before choosing).
 *
 * No collision metric exists: masked policies never enter obstacles or cut corners.
 */

export const EVAL_SCHEMA_VERSION = '1.0.0'

/** Move budget: 3 × the optimal number of moves, plus 10 so very short episodes are not trivially cut. */
export function stepBudget(optimalSteps: number): number {
  return 3 * optimalSteps + 10
}

export type PolicyId = 'expert_astar' | 'greedy' | 'random_valid' | 'logreg' | 'mlp'

export type EpisodeOutcome = 'arrived' | 'loop' | 'step_limit' | 'no_valid_action'

/** Outcome for episodes whose goal is unreachable from the start (policies cannot know this). */
export type EpisodeEndReason = EpisodeOutcome | 'not_attempted'

/** episodes-<policy>.csv — one row per (episode, policy). */
export interface PolicyEpisodeRecord {
  readonly split: SplitName
  readonly policy: PolicyId
  /** Model file for learned policies (e.g. 'policy-mlp-v1'); null otherwise. */
  readonly model_id: string | null
  readonly map_seed: number
  readonly map_id: string
  readonly grid_size: number
  readonly obstacle_density: number
  readonly reachable: boolean
  readonly end_reason: EpisodeEndReason
  readonly success: boolean
  /** Moves made. */
  readonly steps: number
  /** A* optimal moves (path_cells − 1); null when unreachable. */
  readonly optimal_steps: number | null
  /** Cost of the cell path actually taken (cells; orthogonal 1, diagonal √2). */
  readonly path_cost: number
  readonly optimal_cost: number | null
  /** path_cost / optimal_cost for successful episodes; null otherwise. */
  readonly cost_ratio: number | null
  /**
   * Distance driven when the taken cell path is followed with the shared kinematics
   * (followPath, ROBOT_LIMITS, fixed 1/60 s steps) — only for successful episodes, else null.
   */
  readonly driven_distance_m: number | null
  /** Same for the A* path of this episode (identical for every policy). */
  readonly expert_driven_distance_m: number | null
  /** Moves whose chosen action was in the optimal-action set of the state actually visited. */
  readonly optimal_moves: number
  /** Index of the first move outside the optimal set (null if none). */
  readonly first_suboptimal_step: number | null
  /** Median / p95 wall time of choosing one action (ms) in this episode; null for expert. */
  readonly decision_ms_median: number | null
  readonly decision_ms_p95: number | null
}
