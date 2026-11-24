import { isInBounds, type GridCell, type GridSpec } from './coordinates'

const FREE = 0
const OBSTACLE = 1

/**
 * Immutable obstacle map. Cells are stored row-major (`index = row * cols + col`)
 * so pathfinding can index them in O(1); every change copies the array.
 */
export interface GridMap {
  readonly spec: GridSpec
  readonly cells: Readonly<Uint8Array>
}

function indexOf(spec: GridSpec, cell: GridCell): number {
  return cell.row * spec.cols + cell.col
}

export function createGridMap(spec: GridSpec, obstacles: Iterable<GridCell> = []): GridMap {
  const cells = new Uint8Array(spec.cols * spec.rows)
  for (const cell of obstacles) {
    if (isInBounds(spec, cell)) cells[indexOf(spec, cell)] = OBSTACLE
  }
  return { spec, cells }
}

/** Out-of-bounds cells count as blocked so pathfinding treats the map edge as a wall. */
export function isBlocked(map: GridMap, cell: GridCell): boolean {
  if (!isInBounds(map.spec, cell)) return true
  return map.cells[indexOf(map.spec, cell)] === OBSTACLE
}

export function isWalkable(map: GridMap, cell: GridCell): boolean {
  return !isBlocked(map, cell)
}

/** Returns the same instance on a no-op or out-of-bounds cell so callers (e.g. React) can skip updates. */
export function setObstacle(map: GridMap, cell: GridCell, blocked: boolean): GridMap {
  if (!isInBounds(map.spec, cell)) return map
  const index = indexOf(map.spec, cell)
  const value = blocked ? OBSTACLE : FREE
  if (map.cells[index] === value) return map
  const cells = map.cells.slice()
  cells[index] = value
  return { spec: map.spec, cells }
}

export function toggleObstacle(map: GridMap, cell: GridCell): GridMap {
  if (!isInBounds(map.spec, cell)) return map
  return setObstacle(map, cell, !isBlocked(map, cell))
}

/** Obstacle cells in row-major order (by row, then col). */
export function listObstacles(map: GridMap): GridCell[] {
  const { cols } = map.spec
  const result: GridCell[] = []
  map.cells.forEach((value, index) => {
    if (value === OBSTACLE) result.push({ col: index % cols, row: Math.floor(index / cols) })
  })
  return result
}
