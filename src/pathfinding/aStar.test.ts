import { describe, expect, it } from 'vitest'
import { GRID, type GridCell, type GridSpec } from '../map/coordinates'
import { createGridMap, isBlocked, type GridMap } from '../map/gridMap'
import { findPath, pathCost } from './aStar'

const SPEC: GridSpec = { cols: 10, rows: 10, cellSize: 1 }
const c = (col: number, row: number): GridCell => ({ col, row })

/** Mulberry32: tiny seeded PRNG so random maps are reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** O(n²) Dijkstra with the same movement rules, written independently of the A* code. */
function referenceCost(map: GridMap, start: GridCell, goal: GridCell): number | null {
  const { cols, rows } = map.spec
  const free = (col: number, row: number) => !isBlocked(map, c(col, row))
  if (!free(goal.col, goal.row)) return null
  const dist: number[][] = Array.from({ length: rows }, () => Array<number>(cols).fill(Infinity))
  const done: boolean[][] = Array.from({ length: rows }, () => Array<boolean>(cols).fill(false))
  dist[start.row][start.col] = 0
  for (;;) {
    let best: GridCell | null = null
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        if (!done[row][col] && dist[row][col] < Infinity && (!best || dist[row][col] < dist[best.row][best.col])) {
          best = c(col, row)
        }
      }
    }
    if (!best) return null
    if (best.col === goal.col && best.row === goal.row) return dist[best.row][best.col]
    done[best.row][best.col] = true
    for (let dRow = -1; dRow <= 1; dRow++) {
      for (let dCol = -1; dCol <= 1; dCol++) {
        if (dCol === 0 && dRow === 0) continue
        const nCol = best.col + dCol
        const nRow = best.row + dRow
        if (!free(nCol, nRow)) continue
        if (dCol !== 0 && dRow !== 0 && (!free(best.col + dCol, best.row) || !free(best.col, best.row + dRow))) {
          continue
        }
        const nd = dist[best.row][best.col] + (dCol !== 0 && dRow !== 0 ? Math.SQRT2 : 1)
        if (nd < dist[nRow][nCol]) dist[nRow][nCol] = nd
      }
    }
  }
}

/** Every step is a legal 8-neighbor move with no corner cutting, and no cell (except start) is blocked. */
function expectValidPath(map: GridMap, path: GridCell[], start: GridCell, goal: GridCell) {
  expect(path[0]).toEqual(start)
  expect(path[path.length - 1]).toEqual(goal)
  path.slice(1).forEach((cell) => expect(isBlocked(map, cell)).toBe(false))
  for (let i = 1; i < path.length; i++) {
    const dCol = path[i].col - path[i - 1].col
    const dRow = path[i].row - path[i - 1].row
    expect(Math.max(Math.abs(dCol), Math.abs(dRow))).toBe(1)
    if (dCol !== 0 && dRow !== 0) {
      expect(isBlocked(map, c(path[i - 1].col + dCol, path[i - 1].row))).toBe(false)
      expect(isBlocked(map, c(path[i - 1].col, path[i - 1].row + dRow))).toBe(false)
    }
  }
}

describe('pathCost', () => {
  it('is 0 for empty and single-cell paths', () => {
    expect(pathCost([])).toBe(0)
    expect(pathCost([c(3, 3)])).toBe(0)
  })

  it('counts 1 per orthogonal and √2 per diagonal step', () => {
    expect(pathCost([c(0, 0), c(1, 0), c(2, 1), c(2, 2)])).toBeCloseTo(2 + Math.SQRT2)
  })
})

describe('findPath', () => {
  it('finds a straight orthogonal path', () => {
    const map = createGridMap(SPEC)
    const path = findPath(map, c(1, 4), c(7, 4))
    expect(path).toEqual(Array.from({ length: 7 }, (_, i) => c(1 + i, 4)))
    expect(pathCost(path!)).toBe(6)
  })

  it('finds a pure diagonal path with cost n√2', () => {
    const map = createGridMap(SPEC)
    const path = findPath(map, c(0, 0), c(6, 6))!
    expect(path).toEqual(Array.from({ length: 7 }, (_, i) => c(i, i)))
    expect(pathCost(path)).toBeCloseTo(6 * Math.SQRT2)
  })

  it('detours around a wall', () => {
    // Vertical wall at col 5, rows 0..7; gap at rows 8..9.
    const wall = Array.from({ length: 8 }, (_, row) => c(5, row))
    const map = createGridMap(SPEC, wall)
    const start = c(2, 2)
    const goal = c(8, 2)
    const path = findPath(map, start, goal)!
    expectValidPath(map, path, start, goal)
    expect(path.some((cell) => cell.col === 5 && cell.row >= 8)).toBe(true)
    expect(pathCost(path)).toBeCloseTo(referenceCost(map, start, goal)!)
  })

  it('returns null when the goal is enclosed', () => {
    const ring = [c(5, 4), c(6, 4), c(7, 4), c(5, 5), c(7, 5), c(5, 6), c(6, 6), c(7, 6)]
    const map = createGridMap(SPEC, ring)
    expect(findPath(map, c(0, 0), c(6, 5))).toBeNull()
  })

  it('returns [start] when start equals goal', () => {
    const map = createGridMap(SPEC)
    const start = c(3, 3)
    const path = findPath(map, start, c(3, 3))
    expect(path).toEqual([c(3, 3)])
    expect(path![0]).not.toBe(start)
  })

  it('returns null when start equals goal and that cell is blocked', () => {
    const map = createGridMap(SPEC, [c(3, 3)])
    expect(findPath(map, c(3, 3), c(3, 3))).toBeNull()
  })

  it('returns null when the goal is blocked', () => {
    const map = createGridMap(SPEC, [c(5, 5)])
    expect(findPath(map, c(0, 0), c(5, 5))).toBeNull()
  })

  it('returns null when start or goal is out of bounds', () => {
    const map = createGridMap(SPEC)
    expect(findPath(map, c(-1, 0), c(5, 5))).toBeNull()
    expect(findPath(map, c(0, 10), c(5, 5))).toBeNull()
    expect(findPath(map, c(0, 0), c(10, 0))).toBeNull()
    expect(findPath(map, c(0, 0), c(0, -1))).toBeNull()
    expect(findPath(map, c(0, 0), c(1.5, 2))).toBeNull()
  })

  it('still plans when the start cell is an obstacle', () => {
    const map = createGridMap(SPEC, [c(2, 2)])
    const path = findPath(map, c(2, 2), c(2, 6))!
    expectValidPath(map, path, c(2, 2), c(2, 6))
    expect(pathCost(path)).toBe(4)
  })

  it('forbids corner cutting past a single orthogonal obstacle', () => {
    // (1,0) is blocked, so (0,0) → (1,1) may not go diagonally.
    const map = createGridMap(SPEC, [c(1, 0)])
    const path = findPath(map, c(0, 0), c(1, 1))!
    expect(path).toEqual([c(0, 0), c(0, 1), c(1, 1)])
    expect(pathCost(path)).toBe(2)
  })

  it('forbids squeezing between two diagonal obstacles', () => {
    // Obstacles at (1,0) and (0,1) seal (0,0) off from (1,1) entirely.
    const map = createGridMap(SPEC, [c(1, 0), c(0, 1)])
    expect(findPath(map, c(0, 0), c(1, 1))).toBeNull()
    expect(findPath(map, c(1, 1), c(0, 0))).toBeNull()
  })

  it('does not cut through a diagonal gap in a wall', () => {
    // Diagonal wall from (0,4) up to (4,0): touching only at corners, it must still block.
    const wall = Array.from({ length: 5 }, (_, i) => c(i, 4 - i))
    const map = createGridMap(SPEC, wall)
    expect(findPath(map, c(0, 0), c(9, 9))).toBeNull()
  })

  it('follows map edges and spans corner to corner on the 20×20 grid', () => {
    const edgeMap = createGridMap(SPEC)
    const edge = findPath(edgeMap, c(0, 0), c(9, 0))!
    expect(edge).toEqual(Array.from({ length: 10 }, (_, i) => c(i, 0)))

    const map = createGridMap(GRID)
    const path = findPath(map, c(0, 0), c(19, 19))!
    expectValidPath(map, path, c(0, 0), c(19, 19))
    expect(path).toHaveLength(20)
    expect(pathCost(path)).toBeCloseTo(19 * Math.SQRT2)

    // Force a hug along the bottom-right edge with a wall that leaves only the last column open.
    const blocked = createGridMap(
      GRID,
      Array.from({ length: 19 }, (_, col) => c(col, 10)),
    )
    const around = findPath(blocked, c(0, 0), c(0, 19))!
    expectValidPath(blocked, around, c(0, 0), c(0, 19))
    expect(around.some((cell) => cell.col === 19 && cell.row === 10)).toBe(true)
    expect(pathCost(around)).toBeCloseTo(referenceCost(blocked, c(0, 0), c(0, 19))!)
  })

  it('matches a reference Dijkstra on random seeded maps', () => {
    const spec: GridSpec = { cols: 16, rows: 12, cellSize: 1 }
    let compared = 0
    let unreachable = 0
    for (let seed = 1; seed <= 40; seed++) {
      const rand = mulberry32(seed)
      const obstacles: GridCell[] = []
      for (let row = 0; row < spec.rows; row++) {
        for (let col = 0; col < spec.cols; col++) {
          if (rand() < 0.28) obstacles.push(c(col, row))
        }
      }
      const map = createGridMap(spec, obstacles)
      const start = c(Math.floor(rand() * spec.cols), Math.floor(rand() * spec.rows))
      const goal = c(Math.floor(rand() * spec.cols), Math.floor(rand() * spec.rows))
      const expected = referenceCost(map, start, goal)
      const path = findPath(map, start, goal)
      if (expected === null) {
        expect(path).toBeNull()
        unreachable++
      } else {
        expect(path).not.toBeNull()
        expectValidPath(map, path!, start, goal)
        expect(pathCost(path!)).toBeCloseTo(expected, 9)
        compared++
      }
    }
    // Guard against a degenerate generator that never exercises one of the branches.
    expect(compared).toBeGreaterThan(10)
    expect(unreachable).toBeGreaterThan(0)
  })

  it('is deterministic for the same input', () => {
    const rand = mulberry32(7)
    const obstacles: GridCell[] = []
    for (let i = 0; i < 80; i++) obstacles.push(c(Math.floor(rand() * 20), Math.floor(rand() * 20)))
    const map = createGridMap(GRID, obstacles.filter((o) => !(o.col === 0 && o.row === 0) && !(o.col === 19 && o.row === 19)))
    const first = findPath(map, c(0, 0), c(19, 19))
    const second = findPath(map, c(0, 0), c(19, 19))
    expect(first).toEqual(second)
  })

  it('works on a non-square map', () => {
    const spec: GridSpec = { cols: 7, rows: 3, cellSize: 1 }
    const map = createGridMap(spec, [c(3, 0), c(3, 1)])
    const start = c(0, 0)
    const goal = c(6, 0)
    const path = findPath(map, start, goal)!
    expectValidPath(map, path, start, goal)
    expect(path.some((cell) => cell.col === 3 && cell.row === 2)).toBe(true)
    expect(pathCost(path)).toBeCloseTo(referenceCost(map, start, goal)!)
    // Indexing must use cols, not rows: the far corner is reachable.
    expect(findPath(createGridMap(spec), c(0, 2), c(6, 0))).toHaveLength(7)
  })
})
