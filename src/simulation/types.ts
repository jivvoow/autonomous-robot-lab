import type { GridCell } from '../map/coordinates'

/** What a click on the grid does. */
export type EditMode = 'goal' | 'obstacle'

/**
 * Robot drive state.
 * - `paused`: a route is active but the user stopped the robot; resuming continues it.
 * - `unreachable`: A* found no path to the goal; the robot finishes its current cell move
 *   and waits until an obstacle edit opens a route.
 * - `stuck`: the learned policy's rollout ended without reaching the goal (it revisited a cell,
 *   had no valid move or ran out of its step budget); the robot drove the rollout up to that
 *   point and waits for an obstacle edit or a new goal.
 */
export type DriveStatus = 'idle' | 'moving' | 'paused' | 'arrived' | 'unreachable' | 'stuck'

/**
 * Who plans the route in the Simulation view.
 * - `astar`: the full-map A* planner (optimal).
 * - `mlp_policy`: the imitation-learned MLP (models/policy-mlp-v1.json) choosing one move at a time
 *   from the local 11×11 window; its route is the step-by-step rollout of those choices.
 */
export type PlannerId = 'astar' | 'mlp_policy'

/** Why a policy rollout stopped short of the goal (see src/ml/evalSchema.ts). */
export type PolicyStopReason = 'loop' | 'no_valid_action' | 'step_limit'

/** Odometry for the current trip (since the goal was set). Mutated every frame. */
export interface TripStats {
  /** Distance actually driven, in meters. */
  distance: number
  /** Time spent driving (pauses excluded), in seconds. */
  elapsed: number
}

/** Simulation events for the dashboard log. `time` is seconds since the simulation started. */
export type SimEvent = { readonly id: number; readonly time: number } & (
  /**
   * A goal was set. `plannedDistance` is the planner's route length (for the policy: the rollout up
   * to where it ends); `referenceDistance` is the A* optimum for comparison (null if no path exists).
   */
  | {
      readonly kind: 'goal-set'
      readonly goal: GridCell
      readonly planner: PlannerId
      readonly plannedDistance: number
      readonly referenceDistance: number | null
    }
  /** The learned policy's route ends without reaching the goal after `moves` moves. */
  | { readonly kind: 'policy-stuck'; readonly reason: PolicyStopReason; readonly moves: number }
  /** A route recomputation after the goal's first plan; `plannedDistance` is null when no path was found. */
  | { readonly kind: 'replanned'; readonly plannedDistance: number | null }
  /** The goal had no path when it was set. */
  | { readonly kind: 'unreachable'; readonly goal: GridCell }
  | { readonly kind: 'paused' }
  | { readonly kind: 'resumed' }
  | { readonly kind: 'cancelled' }
  /** Every obstacle was removed at once; `removed` is how many there were. */
  | { readonly kind: 'obstacles-cleared'; readonly removed: number }
  | { readonly kind: 'arrived'; readonly distance: number; readonly elapsed: number }
)

/** Distributes Omit over a union so each event variant keeps its own fields. */
export type SimEventInput = SimEvent extends infer E ? (E extends SimEvent ? Omit<E, 'id' | 'time'> : never) : never
