/*
 * Best-first grid search shared by Dijkstra, A* and Weighted A* (contract: `./types.ts`;
 * cell ↔ world convention: `map/coordinates.ts`).
 *
 * - f = g + w·h with the octile-distance heuristic h (admissible and consistent).
 *   Dijkstra is w = 0, A* is w = 1, Weighted A* uses `options.weight` (finite, ≥ 1).
 * - 8-directional movement: orthogonal step costs 1, diagonal step costs √2 (cell units).
 * - No corner cutting: a diagonal step is allowed only when BOTH orthogonal cells it passes
 *   between are walkable, so the robot never clips an obstacle corner or squeezes between
 *   two diagonally touching obstacles. The map edge acts as a wall.
 * - The start cell itself may be an obstacle: the robot is already standing there (e.g. the
 *   user just placed an obstacle under it), so it must still be able to drive away.
 * - Closed set with lazy deletion; closed nodes are never reopened. With a consistent
 *   heuristic that is exact for w ≤ 1, and for w > 1 it keeps the standard bound
 *   cost ≤ w · optimal.
 * - Deterministic: fixed neighbor order and tie-breaking. On equal f, the node with the
 *   smaller h (= closer to the goal) is expanded first, which keeps the search heading toward
 *   the goal instead of fanning out and zig-zagging; remaining ties are broken
 *   first-in-first-out by insertion order. Dijkstra stores h = 0, so its ties are pure FIFO.
 */
import { isInBounds, type GridCell } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import type { SearchOptions, SearchResult, SearchStats } from './types'

const OBSTACLE = 1
const SQRT2 = Math.SQRT2
const OCTILE_DIAGONAL_EXTRA = SQRT2 - 2
/** Tolerance for comparing float f/h scores built from sums of √2. */
const EPSILON = 1e-9
const INITIAL_HEAP_CAPACITY = 256

/** Orthogonal neighbors first, then diagonals; order fixes the output for equal-cost paths. */
const NEIGHBOR_D_COL = Int8Array.of(1, 0, -1, 0, 1, -1, -1, 1)
const NEIGHBOR_D_ROW = Int8Array.of(0, 1, 0, -1, 1, 1, -1, -1)
const ORTHOGONAL_NEIGHBORS = 4

const EMPTY_STATS: SearchStats = { nodesExpanded: 0, nodesGenerated: 0 }

/** Heuristic weight w in f = g + w·h. Throws RangeError for an invalid Weighted A* weight. */
export function heuristicWeight(options: SearchOptions): number {
  switch (options.algorithm) {
    case 'dijkstra':
      return 0
    case 'astar':
      return 1
    case 'weighted-astar': {
      const { weight } = options
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 1) {
        throw new RangeError(`weighted-astar requires a finite weight >= 1, got ${String(weight)}`)
      }
      return weight
    }
    default:
      throw new RangeError(`unknown algorithm: ${String((options as { algorithm: unknown }).algorithm)}`)
  }
}

/**
 * Open set as a binary heap of entry ids. Entry data lives in parallel typed arrays indexed by
 * id, and ids are assigned in push order, so the id doubles as the FIFO tie-breaker.
 */
class OpenSet {
  heap = new Int32Array(INITIAL_HEAP_CAPACITY)
  size = 0
  cell = new Int32Array(INITIAL_HEAP_CAPACITY)
  f = new Float64Array(INITIAL_HEAP_CAPACITY)
  h = new Float64Array(INITIAL_HEAP_CAPACITY)
  count = 0

  private before(a: number, b: number): boolean {
    const df = this.f[a] - this.f[b]
    if (df > EPSILON || df < -EPSILON) return df < 0
    const dh = this.h[a] - this.h[b]
    if (dh > EPSILON || dh < -EPSILON) return dh < 0
    return a < b
  }

  private grow(): void {
    const capacity = this.cell.length * 2
    const grow64 = (src: Float64Array) => {
      const next = new Float64Array(capacity)
      next.set(src)
      return next
    }
    const cell = new Int32Array(capacity)
    cell.set(this.cell)
    const heap = new Int32Array(capacity)
    heap.set(this.heap)
    this.cell = cell
    this.heap = heap
    this.f = grow64(this.f)
    this.h = grow64(this.h)
  }

  push(cellIndex: number, f: number, h: number): void {
    if (this.count === this.cell.length) this.grow()
    const id = this.count++
    this.cell[id] = cellIndex
    this.f[id] = f
    this.h[id] = h
    const heap = this.heap
    let i = this.size++
    while (i > 0) {
      const parent = (i - 1) >> 1
      const parentId = heap[parent]
      if (!this.before(id, parentId)) break
      heap[i] = parentId
      i = parent
    }
    heap[i] = id
  }

  /** Removes the best entry and returns its cell index. Caller checks `size > 0`. */
  pop(): number {
    const heap = this.heap
    const top = heap[0]
    const last = heap[--this.size]
    const size = this.size
    if (size > 0) {
      let i = 0
      for (;;) {
        const left = 2 * i + 1
        if (left >= size) break
        const right = left + 1
        let child = left
        if (right < size && this.before(heap[right], heap[left])) child = right
        if (!this.before(heap[child], last)) break
        heap[i] = heap[child]
        i = child
      }
      heap[i] = last
    }
    return this.cell[top]
  }
}

/** Plans a cell path from start to goal with the algorithm selected in `options`. */
export function search(map: GridMap, start: GridCell, goal: GridCell, options: SearchOptions): SearchResult {
  const w = heuristicWeight(options)
  const { spec, cells } = map
  const { cols, rows } = spec

  if (!isInBounds(spec, start) || !isInBounds(spec, goal)) return invalid()
  const goalIndex = goal.row * cols + goal.col
  if (cells[goalIndex] === OBSTACLE) return invalid()

  const goalCol = goal.col
  const goalRow = goal.row
  const startIndex = start.row * cols + start.col
  const cellCount = cols * rows
  const gScore = new Float64Array(cellCount).fill(Infinity)
  const parent = new Int32Array(cellCount).fill(-1)
  const closed = new Uint8Array(cellCount)
  const open = new OpenSet()

  let nodesExpanded = 0
  let nodesGenerated = 0

  gScore[startIndex] = 0
  const startH = w === 0 ? 0 : octile(goalCol - start.col, goalRow - start.row)
  open.push(startIndex, w * startH, startH)
  nodesGenerated++

  while (open.size > 0) {
    const index = open.pop()
    // Lazy deletion: stale duplicates of already-expanded cells are skipped and not counted.
    if (closed[index] === 1) continue
    closed[index] = 1
    nodesExpanded++
    if (index === goalIndex) {
      const path = reconstruct(parent, goalIndex, cols)
      return { termination: 'found', path, cost: gScore[goalIndex], stats: { nodesExpanded, nodesGenerated } }
    }

    const col = index % cols
    const row = (index - col) / cols
    const g = gScore[index]

    for (let k = 0; k < NEIGHBOR_D_COL.length; k++) {
      const dCol = NEIGHBOR_D_COL[k]
      const dRow = NEIGHBOR_D_ROW[k]
      const nCol = col + dCol
      const nRow = row + dRow
      if (nCol < 0 || nCol >= cols || nRow < 0 || nRow >= rows) continue
      const nIndex = nRow * cols + nCol
      if (cells[nIndex] === OBSTACLE || closed[nIndex] === 1) continue
      const diagonal = k >= ORTHOGONAL_NEIGHBORS
      // Both orthogonal cells are in bounds whenever the diagonal target is.
      if (diagonal && (cells[row * cols + nCol] === OBSTACLE || cells[nRow * cols + col] === OBSTACLE)) continue

      const tentative = g + (diagonal ? SQRT2 : 1)
      if (tentative >= gScore[nIndex] - EPSILON) continue

      gScore[nIndex] = tentative
      parent[nIndex] = index
      const h = w === 0 ? 0 : octile(goalCol - nCol, goalRow - nRow)
      open.push(nIndex, tentative + w * h, h)
      nodesGenerated++
    }
  }
  return { termination: 'no_path', path: null, cost: null, stats: { nodesExpanded, nodesGenerated } }
}

function invalid(): SearchResult {
  return { termination: 'invalid_input', path: null, cost: null, stats: { ...EMPTY_STATS } }
}

function octile(dCol: number, dRow: number): number {
  const dx = dCol < 0 ? -dCol : dCol
  const dy = dRow < 0 ? -dRow : dRow
  return dx + dy + OCTILE_DIAGONAL_EXTRA * (dx < dy ? dx : dy)
}

function reconstruct(parent: Int32Array, goalIndex: number, cols: number): GridCell[] {
  const path: GridCell[] = []
  for (let i = goalIndex; i !== -1; i = parent[i]) {
    path.push({ col: i % cols, row: Math.floor(i / cols) })
  }
  return path.reverse()
}
