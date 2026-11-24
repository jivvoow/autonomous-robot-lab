import { isInBounds, type GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import { search } from '../pathfinding/search'
import type { SearchTermination } from '../pathfinding/types'
import { actionCost, actionFromDelta, validActionMask } from './features'
import { ACTIONS, type ActionId, type ActionMask } from './schema'

/*
 * Expert labels.
 *
 * - Primary label: the direction of A*'s next cell (search() with its deterministic tie-breaking).
 * - Optimal set: every valid action a with d(s) = cost(a) + d(s + a), where d is the cost-to-go
 *   field. The move graph between free cells is symmetric (a move u → v needs v free, the reverse
 *   needs u free, and a diagonal needs the same two orthogonal cells either way; costs are equal),
 *   so cost-to-go equals the Dijkstra distance FROM the goal over free cells.
 * - An obstacle cell can be left but never entered (search() allows an obstacle start), so its
 *   cost-to-go is the one-step lookahead min over its valid actions of cost + d(neighbour).
 */

const OBSTACLE = 1
/** Tolerance for comparing sums of 1 and √2 (same as search.ts). Distinct path costs differ by far more. */
export const COST_EPSILON = 1e-9
const INITIAL_HEAP_CAPACITY = 256

/** Min-heap of (cost, cell). Tie order does not matter: only the final distances are read. */
class CostHeap {
  cost = new Float64Array(INITIAL_HEAP_CAPACITY)
  cell = new Int32Array(INITIAL_HEAP_CAPACITY)
  size = 0
  /** Cost of the entry returned by the last pop(). */
  lastCost = 0

  push(cost: number, cell: number): void {
    if (this.size === this.cost.length) {
      const grownCost = new Float64Array(this.size * 2)
      grownCost.set(this.cost)
      const grownCell = new Int32Array(this.size * 2)
      grownCell.set(this.cell)
      this.cost = grownCost
      this.cell = grownCell
    }
    let i = this.size++
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (this.cost[parent] <= cost) break
      this.cost[i] = this.cost[parent]
      this.cell[i] = this.cell[parent]
      i = parent
    }
    this.cost[i] = cost
    this.cell[i] = cell
  }

  /** Pops the minimum; returns its cell and leaves its cost in `lastCost`. Caller checks size > 0. */
  pop(): number {
    const topCell = this.cell[0]
    this.lastCost = this.cost[0]
    const n = --this.size
    if (n > 0) {
      const cost = this.cost[n]
      const cell = this.cell[n]
      let i = 0
      for (;;) {
        const left = 2 * i + 1
        if (left >= n) break
        const right = left + 1
        const child = right < n && this.cost[right] < this.cost[left] ? right : left
        if (this.cost[child] >= cost) break
        this.cost[i] = this.cost[child]
        this.cell[i] = this.cell[child]
        i = child
      }
      this.cost[i] = cost
      this.cell[i] = cell
    }
    return topCell
  }
}

/**
 * Optimal cost-to-go (cells) from every cell to `goal`, row-major; Infinity where the goal is
 * unreachable. Throws RangeError if the goal is outside the map or an obstacle (a caller error).
 */
export function costToGoField(map: GridMap, goal: GridCell): Float64Array {
  const { cols, rows } = map.spec
  const { cells } = map
  if (!isInBounds(map.spec, goal)) throw new RangeError(`goal (${goal.col}, ${goal.row}) is outside the map`)
  const goalIndex = goal.row * cols + goal.col
  if (cells[goalIndex] === OBSTACLE) throw new RangeError(`goal (${goal.col}, ${goal.row}) is an obstacle`)

  const field = new Float64Array(cols * rows).fill(Infinity)
  const done = new Uint8Array(cols * rows)
  const heap = new CostHeap()
  field[goalIndex] = 0
  heap.push(0, goalIndex)
  while (heap.size > 0) {
    const index = heap.pop()
    if (done[index] === 1) continue
    done[index] = 1
    const d = heap.lastCost
    const col = index % cols
    const row = (index - col) / cols
    const mask = validActionMask(map, { col, row })
    for (let a = 0; a < ACTIONS.length; a++) {
      if ((mask & (1 << a)) === 0) continue
      const next = (row + ACTIONS[a].dRow) * cols + (col + ACTIONS[a].dCol)
      if (done[next] === 1) continue
      const candidate = d + actionCost(a as ActionId)
      if (candidate < field[next] - COST_EPSILON) {
        field[next] = candidate
        heap.push(candidate, next)
      }
    }
  }

  // Obstacle cells: leave-only (see header).
  for (let index = 0; index < cells.length; index++) {
    if (cells[index] !== OBSTACLE) continue
    const col = index % cols
    const row = (index - col) / cols
    const mask = validActionMask(map, { col, row })
    let best = Infinity
    for (let a = 0; a < ACTIONS.length; a++) {
      if ((mask & (1 << a)) === 0) continue
      const next = (row + ACTIONS[a].dRow) * cols + (col + ACTIONS[a].dCol)
      best = Math.min(best, actionCost(a as ActionId) + field[next])
    }
    field[index] = best
  }
  return field
}

/** Valid actions that start an optimal path from `cell`; 0 at the goal or where the goal is unreachable. */
export function optimalActionMask(map: GridMap, cell: GridCell, field: Float64Array): ActionMask {
  const { cols } = map.spec
  if (field.length !== map.cells.length) throw new RangeError(`field has ${field.length} cells, map has ${map.cells.length}`)
  if (!isInBounds(map.spec, cell)) throw new RangeError(`cell (${cell.col}, ${cell.row}) is outside the map`)
  const here = field[cell.row * cols + cell.col]
  if (!Number.isFinite(here)) return 0
  const valid = validActionMask(map, cell)
  let mask = 0
  for (let a = 0; a < ACTIONS.length; a++) {
    if ((valid & (1 << a)) === 0) continue
    const next = field[(cell.row + ACTIONS[a].dRow) * cols + (cell.col + ACTIONS[a].dCol)]
    if (Math.abs(here - (actionCost(a as ActionId) + next)) <= COST_EPSILON) mask |= 1 << a
  }
  return mask
}

export type ExpertTrajectory =
  | {
      readonly termination: 'found'
      /** Cells start → goal inclusive (A* path). */
      readonly path: readonly GridCell[]
      /** actions[i] moves path[i] → path[i + 1]; length path.length − 1. */
      readonly actions: readonly ActionId[]
      readonly cost: number
    }
  | { readonly termination: Exclude<SearchTermination, 'found'>; readonly path: null; readonly actions: null; readonly cost: null }

/** A* expert path and its actions. 'no_path' is a valid result; 'invalid_input' mirrors search(). */
export function expertTrajectory(map: GridMap, start: GridCell, goal: GridCell): ExpertTrajectory {
  const result = search(map, start, goal, { algorithm: 'astar' })
  if (result.termination !== 'found') return { termination: result.termination, path: null, actions: null, cost: null }
  if (result.path === null || result.cost === null) throw new Error('search reported found without a path')
  const path = result.path
  const actions: ActionId[] = []
  for (let i = 0; i + 1 < path.length; i++) {
    const action = actionFromDelta(path[i + 1].col - path[i].col, path[i + 1].row - path[i].row)
    if (action === null) throw new Error(`A* path step ${i} is not a single-cell move`)
    actions.push(action)
  }
  return { termination: 'found', path, actions, cost: result.cost }
}
