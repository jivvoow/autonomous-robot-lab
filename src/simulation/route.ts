import { isSameCell, type GridCell } from '../map/coordinates'
import { isWalkable, type GridMap } from '../map/gridMap'
import { findPath } from '../pathfinding/aStar'

/*
 * Route bookkeeping for a robot following a cell path.
 * `next` is the index of the waypoint the robot is currently driving toward;
 * the route is finished once `next === path.length`.
 */

export interface PlanResult {
  readonly path: GridCell[]
  readonly reachable: boolean
}

/**
 * Plans from `from` to `goal`. When the goal is unreachable the route is just `[from]`,
 * so a robot already heading to `from` finishes that move and stops on a cell center.
 */
export function planRoute(map: GridMap, from: GridCell, goal: GridCell): PlanResult {
  const path = findPath(map, from, goal)
  return path ? { path, reachable: true } : { path: [from], reachable: false }
}

/**
 * Cell to plan from: the waypoint the robot is already driving toward, so a replan never
 * makes it stop mid-segment; otherwise the cell it stands on.
 */
export function replanOrigin(path: readonly GridCell[] | null, next: number, robotCell: GridCell): GridCell {
  return path && next < path.length ? path[next] : robotCell
}

/**
 * Cells the robot body may overlap right now: its own cell, the segment it is driving
 * (previous and next waypoint) and, on a diagonal segment, the two cells beside the corner.
 * Obstacles can't be placed there.
 */
export function occupiedCells(
  path: readonly GridCell[] | null,
  next: number,
  robotCell: GridCell,
): GridCell[] {
  const cells = [robotCell]
  if (!path || next >= path.length) return cells
  const to = path[next]
  cells.push(to)
  if (next > 0) {
    const from = path[next - 1]
    cells.push(from)
    if (from.col !== to.col && from.row !== to.row) {
      cells.push({ col: from.col, row: to.row }, { col: to.col, row: from.row })
    }
  }
  return cells
}

export function containsCell(cells: readonly GridCell[], cell: GridCell): boolean {
  return cells.some((c) => isSameCell(c, cell))
}

/**
 * Whether the not-yet-driven part of the path (from waypoint `next - 1` onward) is still
 * drivable on `map`: every cell walkable and no diagonal step cutting an obstacle corner.
 */
export function isRemainingPathValid(map: GridMap, path: readonly GridCell[], next: number): boolean {
  for (let i = Math.max(next, 0); i < path.length; i++) {
    const to = path[i]
    if (!isWalkable(map, to)) return false
    if (i === 0) continue
    const from = path[i - 1]
    if (from.col !== to.col && from.row !== to.row) {
      if (!isWalkable(map, { col: from.col, row: to.row })) return false
      if (!isWalkable(map, { col: to.col, row: from.row })) return false
    }
  }
  return true
}
