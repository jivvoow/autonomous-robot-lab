/*
 * A* on the obstacle grid (see `map/coordinates.ts` for the cell ↔ world convention).
 *
 * - 8-directional movement: orthogonal step costs 1, diagonal step costs √2 (cell units).
 * - No corner cutting: a diagonal step is allowed only when BOTH orthogonal cells it passes
 *   between are walkable, so the robot never clips an obstacle corner or squeezes between
 *   two diagonally touching obstacles.
 * - Octile-distance heuristic (admissible and consistent), so returned paths are optimal and
 *   a closed cell never needs reopening.
 * - The start cell itself may be an obstacle: the robot is already standing there (e.g. the
 *   user just placed an obstacle under it), so it must still be able to drive away.
 * - Deterministic: fixed neighbor order and tie-breaking. On equal f, the node with the
 *   smaller h (= larger g, closer to the goal) is expanded first, which keeps the search
 *   heading toward the goal instead of fanning out and zig-zagging; remaining ties are
 *   broken first-in-first-out by insertion order.
 */
import { isInBounds, type GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import { MinHeap } from './minHeap'

const OBSTACLE = 1
const SQRT2 = Math.SQRT2
/** Tolerance for comparing float f/h scores built from sums of √2. */
const EPSILON = 1e-9

/** Orthogonal neighbors first, then diagonals; order fixes the output for equal-cost paths. */
const NEIGHBOR_OFFSETS: readonly (readonly [dCol: number, dRow: number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
  [1, -1],
]

interface OpenEntry {
  readonly index: number
  readonly f: number
  readonly h: number
  readonly seq: number
}

function isBefore(a: OpenEntry, b: OpenEntry): boolean {
  if (Math.abs(a.f - b.f) > EPSILON) return a.f < b.f
  if (Math.abs(a.h - b.h) > EPSILON) return a.h < b.h
  return a.seq < b.seq
}

function octile(dCol: number, dRow: number): number {
  const dx = Math.abs(dCol)
  const dy = Math.abs(dRow)
  return dx + dy + (SQRT2 - 2) * Math.min(dx, dy)
}

/** Cell path from start to goal inclusive, or null when the goal can't be reached. */
export function findPath(map: GridMap, start: GridCell, goal: GridCell): GridCell[] | null {
  const { spec, cells } = map
  const { cols, rows } = spec
  if (!isInBounds(spec, start) || !isInBounds(spec, goal)) return null

  const goalIndex = goal.row * cols + goal.col
  if (cells[goalIndex] === OBSTACLE) return null

  const startIndex = start.row * cols + start.col
  if (startIndex === goalIndex) return [{ col: start.col, row: start.row }]

  const cellCount = cols * rows
  const gScore = new Float64Array(cellCount).fill(Infinity)
  const parent = new Int32Array(cellCount).fill(-1)
  const closed = new Uint8Array(cellCount)

  const walkable = (col: number, row: number): boolean =>
    col >= 0 && col < cols && row >= 0 && row < rows && cells[row * cols + col] !== OBSTACLE

  const open = new MinHeap<OpenEntry>(isBefore)
  let seq = 0
  gScore[startIndex] = 0
  const startH = octile(goal.col - start.col, goal.row - start.row)
  open.push({ index: startIndex, f: startH, h: startH, seq: seq++ })

  while (open.size > 0) {
    const { index } = open.pop() as OpenEntry
    // Lazy deletion: stale duplicates of already-expanded cells are skipped.
    if (closed[index]) continue
    if (index === goalIndex) return reconstruct(parent, goalIndex, cols)
    closed[index] = 1

    const col = index % cols
    const row = (index - col) / cols
    const g = gScore[index]

    for (const [dCol, dRow] of NEIGHBOR_OFFSETS) {
      const nCol = col + dCol
      const nRow = row + dRow
      if (!walkable(nCol, nRow)) continue
      const diagonal = dCol !== 0 && dRow !== 0
      if (diagonal && !(walkable(col + dCol, row) && walkable(col, row + dRow))) continue

      const nIndex = nRow * cols + nCol
      if (closed[nIndex]) continue
      const tentative = g + (diagonal ? SQRT2 : 1)
      if (tentative >= gScore[nIndex] - EPSILON) continue

      gScore[nIndex] = tentative
      parent[nIndex] = index
      const h = octile(goal.col - nCol, goal.row - nRow)
      open.push({ index: nIndex, f: tentative + h, h, seq: seq++ })
    }
  }
  return null
}

function reconstruct(parent: Int32Array, goalIndex: number, cols: number): GridCell[] {
  const path: GridCell[] = []
  for (let i = goalIndex; i !== -1; i = parent[i]) {
    path.push({ col: i % cols, row: Math.floor(i / cols) })
  }
  return path.reverse()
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
