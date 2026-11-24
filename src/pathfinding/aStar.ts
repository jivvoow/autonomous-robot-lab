/*
 * A* entry point used by the app. The search itself (movement model, octile heuristic,
 * corner-cutting rule, tie-breaking) lives in `./search.ts`, shared with Dijkstra and
 * Weighted A*.
 */
import type { GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import { search } from './search'

const SQRT2 = Math.SQRT2

/** Optimal cell path from start to goal inclusive, or null when the goal can't be reached or inputs are invalid. */
export function findPath(map: GridMap, start: GridCell, goal: GridCell): GridCell[] | null {
  return search(map, start, goal, { algorithm: 'astar' }).path
}

/** Length of a cell path in cell units: 1 per orthogonal step, √2 per diagonal step. 0 for paths of length 0 or 1. */
export function pathCost(path: readonly GridCell[]): number {
  let cost = 0
  for (let i = 1; i < path.length; i++) {
    const diagonal = path[i].col !== path[i - 1].col && path[i].row !== path[i - 1].row
    cost += diagonal ? SQRT2 : 1
  }
  return cost
}
