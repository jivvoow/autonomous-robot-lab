import type { GridCell } from '../map/coordinates'

/** What a click on the grid does. */
export type EditMode = 'goal' | 'obstacle'

/**
 * Robot drive state.
 * - `paused`: a route is active but the user stopped the robot; resuming continues it.
 * - `unreachable`: A* found no path to the goal; the robot finishes its current cell move
 *   and waits until an obstacle edit opens a route.
 */
export type DriveStatus = 'idle' | 'moving' | 'paused' | 'arrived' | 'unreachable'

/** Odometry for the current trip (since the goal was set). Mutated every frame. */
export interface TripStats {
  /** Distance actually driven, in meters. */
  distance: number
  /** Time spent driving (pauses excluded), in seconds. */
  elapsed: number
}

/** Simulation events for the dashboard log. `time` is seconds since the simulation started. */
export type SimEvent = { readonly id: number; readonly time: number } & (
  | { readonly kind: 'goal-set'; readonly goal: GridCell; readonly plannedDistance: number }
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
