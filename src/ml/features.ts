import { isInBounds, type GridCell } from '../map/coordinates'
import { createGridMap, type GridMap } from '../map/gridMap'
import {
  ACTIONS,
  GOAL_DISTANCE_CLIP,
  GOAL_FEATURES,
  SYMMETRIES,
  WINDOW_CELLS,
  WINDOW_RADIUS,
  WINDOW_SIZE,
  type ActionId,
  type ActionMask,
} from './schema'

/*
 * Observation features (FEATURE_VERSION in schema.ts) and the grid symmetries used for
 * augmentation. Pure TS: the dataset generator, the Node evaluator and browser inference all
 * compute features here, so there is a single definition.
 *
 * Move rules are the planners' (src/pathfinding/search.ts): a move needs an in-bounds, free
 * target; a diagonal move additionally needs both orthogonal cells it passes between to be free
 * (no corner cutting). The robot's own cell is not checked, as in search(), so a robot standing
 * on a just-placed obstacle can still drive away.
 */

const OBSTACLE = 1
const BLOCKED = 1
const SQRT2 = Math.SQRT2
const OCTILE_DIAGONAL_EXTRA = SQRT2 - 2
const ALL_ACTIONS_MASK = (1 << ACTIONS.length) - 1
const CENTRE_INDEX = WINDOW_RADIUS * WINDOW_SIZE + WINDOW_RADIUS

// Goal feature slots (layout comment in schema.ts).
const GOAL_UX = 0
const GOAL_UY = 1
const GOAL_DIST = 2
const GOAL_DX = 3
const GOAL_DY = 4
const GOAL_IN_WINDOW = 5

export interface Observation {
  /** WINDOW_CELLS bytes, row-major over dRow then dCol; 1 = obstacle or outside the map. */
  readonly window: Uint8Array
  /** GOAL_FEATURES values in schema order. */
  readonly goal: Float32Array
}

export function isDiagonal(action: ActionId): boolean {
  return ACTIONS[action].dCol !== 0 && ACTIONS[action].dRow !== 0
}

/** Step cost in cells: 1 orthogonal, √2 diagonal (as in search.ts). */
export function actionCost(action: ActionId): number {
  return isDiagonal(action) ? SQRT2 : 1
}

/** Action moving by (dCol, dRow), or null if that is not a single 8-neighbour step. */
export function actionFromDelta(dCol: number, dRow: number): ActionId | null {
  const index = ACTIONS.findIndex((a) => a.dCol === dCol && a.dRow === dRow)
  return index < 0 ? null : (index as ActionId)
}

export function maskSize(mask: ActionMask): number {
  let count = 0
  for (let m = mask; m !== 0; m &= m - 1) count++
  return count
}

export function octileDistance(dCol: number, dRow: number): number {
  const dx = Math.abs(dCol)
  const dy = Math.abs(dRow)
  return dx + dy + OCTILE_DIAGONAL_EXTRA * Math.min(dx, dy)
}

function clampUnit(delta: number): number {
  return Math.max(-WINDOW_RADIUS, Math.min(WINDOW_RADIUS, delta)) / WINDOW_RADIUS
}

/** Local observation of `cell` with goal `goal` (layout in schema.ts). */
export function observe(map: GridMap, cell: GridCell, goal: GridCell): Observation {
  const { cols, rows } = map.spec
  const { cells } = map
  const window = new Uint8Array(WINDOW_CELLS)
  let i = 0
  for (let dRow = -WINDOW_RADIUS; dRow <= WINDOW_RADIUS; dRow++) {
    const row = cell.row + dRow
    for (let dCol = -WINDOW_RADIUS; dCol <= WINDOW_RADIUS; dCol++, i++) {
      const col = cell.col + dCol
      const outside = col < 0 || col >= cols || row < 0 || row >= rows
      window[i] = outside || cells[row * cols + col] === OBSTACLE ? BLOCKED : 0
    }
  }
  window[CENTRE_INDEX] = 0

  const dCol = goal.col - cell.col
  const dRow = goal.row - cell.row
  const goalFeatures = new Float32Array(GOAL_FEATURES)
  // sqrt of a sum of squares (not Math.hypot) so swapped/negated deltas give bit-identical norms.
  const norm = Math.sqrt(dCol * dCol + dRow * dRow)
  goalFeatures[GOAL_UX] = norm === 0 ? 0 : dCol / norm
  goalFeatures[GOAL_UY] = norm === 0 ? 0 : dRow / norm
  goalFeatures[GOAL_DIST] = Math.min(octileDistance(dCol, dRow) / GOAL_DISTANCE_CLIP, 1)
  goalFeatures[GOAL_DX] = clampUnit(dCol)
  goalFeatures[GOAL_DY] = clampUnit(dRow)
  goalFeatures[GOAL_IN_WINDOW] = Math.abs(dCol) <= WINDOW_RADIUS && Math.abs(dRow) <= WINDOW_RADIUS ? 1 : 0
  return { window, goal: goalFeatures }
}

/** Legal moves from `cell`: target in bounds and free, no corner cutting. The cell itself is not checked. */
export function validActionMask(map: GridMap, cell: GridCell): ActionMask {
  const { cols, rows } = map.spec
  const { cells } = map
  const free = (col: number, row: number) => col >= 0 && col < cols && row >= 0 && row < rows && cells[row * cols + col] !== OBSTACLE
  let mask = 0
  ACTIONS.forEach(({ dCol, dRow }, a) => {
    if (!free(cell.col + dCol, cell.row + dRow)) return
    if (dCol !== 0 && dRow !== 0 && (!free(cell.col + dCol, cell.row) || !free(cell.col, cell.row + dRow))) return
    mask |= 1 << a
  })
  return mask
}

/**
 * The same legal-move mask computed from the observation window alone (the window's 3×3 centre
 * holds every cell the move rules look at), so a policy can mask actions without the map.
 */
export function windowActionMask(window: Uint8Array): ActionMask {
  const free = (dCol: number, dRow: number) => window[CENTRE_INDEX + dRow * WINDOW_SIZE + dCol] !== BLOCKED
  let mask = 0
  ACTIONS.forEach(({ dCol, dRow }, a) => {
    if (!free(dCol, dRow)) return
    if (dCol !== 0 && dRow !== 0 && (!free(dCol, 0) || !free(0, dRow))) return
    mask |= 1 << a
  })
  return mask
}

// ---------------------------------------------------------------------------------------------
// Symmetries (D4). Every transform is a permutation (with sign flips for vectors), so a
// transformed sample is bit-identical to the sample observed on the transformed map.

function checkSymmetry(index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= SYMMETRIES.length) {
    throw new RangeError(`symmetry index must be an integer in [0, ${SYMMETRIES.length}), got ${index}`)
  }
}

function applyToDelta(index: number, dCol: number, dRow: number): [number, number] {
  const [c, r] = SYMMETRIES[index].map(dCol, dRow)
  // Normalise -0 so permutation lookups compare cleanly.
  return [c + 0, r + 0]
}

/** ACTION_PERMUTATION[s][a] = action a after symmetry s. */
const ACTION_PERMUTATION: readonly (readonly ActionId[])[] = SYMMETRIES.map((_, s) =>
  ACTIONS.map(({ dCol, dRow }) => {
    const [c, r] = applyToDelta(s, dCol, dRow)
    const action = actionFromDelta(c, r)
    if (action === null) throw new Error(`symmetry ${s} does not map actions onto actions`)
    return action
  }),
)

/** WINDOW_PERMUTATION[s][i] = destination index of window cell i under symmetry s. */
const WINDOW_PERMUTATION: readonly Int32Array[] = SYMMETRIES.map((_, s) => {
  const permutation = new Int32Array(WINDOW_CELLS)
  for (let i = 0; i < WINDOW_CELLS; i++) {
    const dRow = Math.floor(i / WINDOW_SIZE) - WINDOW_RADIUS
    const dCol = (i % WINDOW_SIZE) - WINDOW_RADIUS
    const [c, r] = applyToDelta(s, dCol, dRow)
    permutation[i] = (r + WINDOW_RADIUS) * WINDOW_SIZE + (c + WINDOW_RADIUS)
  }
  return permutation
})

export function transformAction(index: number, action: ActionId): ActionId {
  checkSymmetry(index)
  return ACTION_PERMUTATION[index][action]
}

export function transformMask(index: number, mask: ActionMask): ActionMask {
  checkSymmetry(index)
  if (!Number.isInteger(mask) || mask < 0 || mask > ALL_ACTIONS_MASK) throw new RangeError(`invalid action mask ${mask}`)
  let result = 0
  for (let a = 0; a < ACTIONS.length; a++) if (mask & (1 << a)) result |= 1 << ACTION_PERMUTATION[index][a]
  return result
}

export function transformWindow(index: number, window: Uint8Array): Uint8Array {
  checkSymmetry(index)
  if (window.length !== WINDOW_CELLS) throw new RangeError(`window must have ${WINDOW_CELLS} cells, got ${window.length}`)
  const permutation = WINDOW_PERMUTATION[index]
  const result = new Uint8Array(WINDOW_CELLS)
  for (let i = 0; i < WINDOW_CELLS; i++) result[permutation[i]] = window[i]
  return result
}

/** (ux, uy) and (dx, dy) transform as vectors; dist and inWindow are invariant. */
export function transformGoal(index: number, goal: Float32Array): Float32Array {
  checkSymmetry(index)
  if (goal.length !== GOAL_FEATURES) throw new RangeError(`goal features must have length ${GOAL_FEATURES}, got ${goal.length}`)
  const result = new Float32Array(goal)
  const [ux, uy] = applyToDelta(index, goal[GOAL_UX], goal[GOAL_UY])
  const [dx, dy] = applyToDelta(index, goal[GOAL_DX], goal[GOAL_DY])
  result[GOAL_UX] = ux
  result[GOAL_UY] = uy
  result[GOAL_DX] = dx
  result[GOAL_DY] = dy
  return result
}

export function applySymmetry(index: number, observation: Observation): Observation {
  return { window: transformWindow(index, observation.window), goal: transformGoal(index, observation.goal) }
}

function swapsAxes(index: number): boolean {
  return applyToDelta(index, 1, 0)[0] === 0
}

/**
 * Cell (col, row) of a cols × rows map after symmetry `index`, re-anchored so the transformed
 * map again spans [0, cols') × [0, rows'). Used to build explicitly transformed maps (tests,
 * leakage checks).
 */
export function transformCell(index: number, cols: number, rows: number, cell: GridCell): GridCell {
  checkSymmetry(index)
  const corners = [
    applyToDelta(index, 0, 0),
    applyToDelta(index, cols - 1, 0),
    applyToDelta(index, 0, rows - 1),
    applyToDelta(index, cols - 1, rows - 1),
  ]
  const minCol = Math.min(...corners.map(([c]) => c))
  const minRow = Math.min(...corners.map(([, r]) => r))
  const [c, r] = applyToDelta(index, cell.col, cell.row)
  return { col: c - minCol, row: r - minRow }
}

/** The whole map transformed by symmetry `index` (non-square maps swap cols/rows where needed). */
export function transformMap(index: number, map: GridMap): GridMap {
  checkSymmetry(index)
  const { cols, rows, cellSize } = map.spec
  const spec = swapsAxes(index) ? { cols: rows, rows: cols, cellSize } : { cols, rows, cellSize }
  const obstacles: GridCell[] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (map.cells[row * cols + col] === OBSTACLE) obstacles.push(transformCell(index, cols, rows, { col, row }))
    }
  }
  // createGridMap silently drops out-of-bounds cells, so check first.
  if (obstacles.some((cell) => !isInBounds(spec, cell))) throw new Error('transformMap produced an out-of-bounds cell')
  return createGridMap(spec, obstacles)
}
