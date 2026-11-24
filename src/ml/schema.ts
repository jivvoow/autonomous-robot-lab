/*
 * Imitation-learning dataset contract (Phase 10, see docs/ML_DESIGN.md).
 * Owned by the orchestrator. Pure TypeScript; shared by the dataset generator, the Node
 * episode evaluator and (later) browser inference, so features are computed in one place.
 *
 * Coordinates: grid cells (col, row); col → +X ("east"), row → +Z ("south" in these names).
 */

export const ML_SCHEMA_VERSION = '1.0.0'

/** Bump whenever the feature layout or semantics change; models record the version they need. */
export const FEATURE_VERSION = 'local-window-11@1'

/** Side of the square observation window centred on the robot cell (odd). */
export const WINDOW_SIZE = 11
export const WINDOW_RADIUS = (WINDOW_SIZE - 1) / 2

/** Octile distances (cells) at or above this map to 1 in the normalised distance feature. */
export const GOAL_DISTANCE_CLIP = 32

/**
 * The 8 actions, in label order (index = class id). Same neighbour set and move rules as the
 * planners: orthogonal cost 1, diagonal √2, no corner cutting, map edge = wall.
 */
export const ACTIONS = [
  { name: 'E', dCol: 1, dRow: 0 },
  { name: 'SE', dCol: 1, dRow: 1 },
  { name: 'S', dCol: 0, dRow: 1 },
  { name: 'SW', dCol: -1, dRow: 1 },
  { name: 'W', dCol: -1, dRow: 0 },
  { name: 'NW', dCol: -1, dRow: -1 },
  { name: 'N', dCol: 0, dRow: -1 },
  { name: 'NE', dCol: 1, dRow: -1 },
] as const

export type ActionId = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7

/**
 * Feature vector layout (length FEATURE_LENGTH), split on disk into a uint8 window block and a
 * float32 goal block:
 *
 * window  [0, WINDOW_SIZE²)   row-major over dRow = -R..R, then dCol = -R..R relative to the robot.
 *                              1 = obstacle or outside the map, 0 = free. The centre (robot cell) is 0.
 * goal    [0, GOAL_FEATURES)  in this order:
 *   0 ux, 1 uy      unit vector (dCol, dRow) / ‖·‖ toward the goal (0, 0 only if on the goal)
 *   2 dist          min(octile(robot → goal) / GOAL_DISTANCE_CLIP, 1)
 *   3 dx, 4 dy      clamp(dCol, -R, R) / R and clamp(dRow, -R, R) / R
 *   5 inWindow      1 if the goal lies inside the window, else 0
 *
 * Only local information: no global map, distance field or path is ever part of the input.
 */
export const WINDOW_CELLS = WINDOW_SIZE * WINDOW_SIZE
export const GOAL_FEATURES = 6
export const FEATURE_LENGTH = WINDOW_CELLS + GOAL_FEATURES

/** Bit i set ⇔ action i. Used for valid-action and optimal-action sets. */
export type ActionMask = number

/**
 * The 8 symmetries of the square grid (dihedral group D4), used for training-set augmentation.
 * Index 0 is the identity. Each maps (dCol, dRow) → (dCol', dRow'); windows, goal vectors,
 * actions and masks are transformed together so a transformed sample is exactly the sample of the
 * transformed map.
 */
export const SYMMETRIES = [
  { name: 'id', map: (c: number, r: number) => [c, r] },
  { name: 'rot90', map: (c: number, r: number) => [-r, c] },
  { name: 'rot180', map: (c: number, r: number) => [-c, -r] },
  { name: 'rot270', map: (c: number, r: number) => [r, -c] },
  { name: 'flipH', map: (c: number, r: number) => [-c, r] },
  { name: 'flipV', map: (c: number, r: number) => [c, -r] },
  { name: 'transpose', map: (c: number, r: number) => [r, c] },
  { name: 'antiTranspose', map: (c: number, r: number) => [-r, -c] },
] as const satisfies readonly { name: string; map: (c: number, r: number) => readonly [number, number] }[]

export type SplitName = 'train' | 'val' | 'test' | 'test_ood'

export interface SplitConfig {
  readonly split: SplitName
  /** Distinct per split and from the benchmark's base seed (20261124). */
  readonly base_seed: number
  readonly grid_sizes: readonly number[]
  readonly obstacle_densities: readonly number[]
  readonly maps_per_condition: number
  /** Write all 8 symmetric variants of each sample (training split only). */
  readonly augment: boolean
}

/** Design from docs/ML_DESIGN.md §4. */
export const DEFAULT_SPLITS: readonly SplitConfig[] = [
  { split: 'train', base_seed: 100_001, grid_sizes: [20, 50], obstacle_densities: [0.05, 0.1, 0.2, 0.3], maps_per_condition: 375, augment: true },
  { split: 'val', base_seed: 200_002, grid_sizes: [20, 50], obstacle_densities: [0.05, 0.1, 0.2, 0.3], maps_per_condition: 63, augment: false },
  { split: 'test', base_seed: 300_003, grid_sizes: [20, 50], obstacle_densities: [0.05, 0.1, 0.2, 0.3], maps_per_condition: 63, augment: false },
  // Out of distribution: an unseen grid size and an unseen density, each on its own.
  { split: 'test_ood', base_seed: 400_004, grid_sizes: [100], obstacle_densities: [0.1, 0.2, 0.3], maps_per_condition: 50, augment: false },
  { split: 'test_ood', base_seed: 400_005, grid_sizes: [20, 50], obstacle_densities: [0.4], maps_per_condition: 75, augment: false },
]

/**
 * samples.csv — one row per (state, symmetry). The i-th row corresponds to row i of
 * windows.u8 (WINDOW_CELLS bytes) and goal.f32 (GOAL_FEATURES little-endian float32).
 */
export interface SampleRecord {
  readonly split: SplitName
  readonly map_seed: number
  readonly map_id: string
  readonly grid_size: number
  readonly obstacle_density: number
  /** Index of the state along the expert path (0 = start). */
  readonly step_index: number
  /** Robot cell and goal in the ORIGINAL (untransformed) map. */
  readonly col: number
  readonly row: number
  readonly goal_col: number
  readonly goal_row: number
  /** 0 = identity; augmented rows carry the transformed features and labels. */
  readonly symmetry: number
  /** Primary label: direction of A*'s next cell (after the symmetry). */
  readonly expert_action: ActionId
  /** All actions that start an optimal path (Dijkstra cost-to-go), after the symmetry. Always contains expert_action. */
  readonly optimal_mask: ActionMask
  /** Actions that are legal moves from this cell (in bounds, free, no corner cutting), after the symmetry. */
  readonly valid_mask: ActionMask
  /** Optimal remaining cost (cells) from this state to the goal. */
  readonly cost_to_go: number
}

/** episodes.csv — one row per generated map (including unreachable and failed ones). */
export interface EpisodeRecord {
  readonly split: SplitName
  readonly map_seed: number
  /** Empty when map generation failed. */
  readonly map_id: string
  readonly grid_size: number
  readonly obstacle_density: number
  readonly start_col: number | null
  readonly start_row: number | null
  readonly goal_col: number | null
  readonly goal_row: number | null
  readonly generation_status: 'ok' | 'failed'
  readonly reachable: boolean | null
  /** A* optimal cost in cells; null when unreachable or failed. */
  readonly optimal_cost: number | null
  /** Expert path length in cells (start and goal included); null when unreachable or failed. */
  readonly path_cells: number | null
  /** Samples written for this map before augmentation (= path_cells − 1 for reachable maps). */
  readonly states: number
}
