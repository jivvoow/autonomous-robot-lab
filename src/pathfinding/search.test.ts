import { describe, expect, it } from 'vitest'
import type { GridCell, GridSpec } from '../map/coordinates'
import { createGridMap, isBlocked, type GridMap } from '../map/gridMap'
import { pathCost } from './aStar'
import { heuristicWeight, search } from './search'
import type { SearchOptions } from './types'

const c = (col: number, row: number): GridCell => ({ col, row })
const DIJKSTRA: SearchOptions = { algorithm: 'dijkstra' }
const ASTAR: SearchOptions = { algorithm: 'astar' }
const WEIGHTS = [1.5, 2, 3] as const
const ALL_OPTIONS: SearchOptions[] = [DIJKSTRA, ASTAR, ...WEIGHTS.map((weight) => ({ algorithm: 'weighted-astar' as const, weight }))]

/** Mulberry32: tiny seeded PRNG so random maps are reproducible (same generator as aStar.test.ts). */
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

interface Scenario {
  readonly map: GridMap
  readonly start: GridCell
  readonly goal: GridCell
}

/** Seeded maps of a few sizes and densities; start/goal are uniform, so some are blocked or unreachable. */
function randomScenarios(count: number): Scenario[] {
  const specs: GridSpec[] = [
    { cols: 16, rows: 12, cellSize: 1 },
    { cols: 30, rows: 30, cellSize: 1 },
    { cols: 9, rows: 23, cellSize: 1 },
  ]
  const densities = [0.1, 0.25, 0.35]
  const scenarios: Scenario[] = []
  for (let seed = 1; seed <= count; seed++) {
    const rand = mulberry32(seed)
    const spec = specs[seed % specs.length]
    const density = densities[Math.floor(seed / specs.length) % densities.length]
    const obstacles: GridCell[] = []
    for (let row = 0; row < spec.rows; row++) {
      for (let col = 0; col < spec.cols; col++) {
        if (rand() < density) obstacles.push(c(col, row))
      }
    }
    const map = createGridMap(spec, obstacles)
    const start = c(Math.floor(rand() * spec.cols), Math.floor(rand() * spec.rows))
    const goal = c(Math.floor(rand() * spec.cols), Math.floor(rand() * spec.rows))
    scenarios.push({ map, start, goal })
  }
  return scenarios
}

const free = (map: GridMap, col: number, row: number) => !isBlocked(map, c(col, row))

/** Legal move under the shared rules: 8-neighbor, target walkable, no corner cutting. */
function canStep(map: GridMap, from: GridCell, dCol: number, dRow: number): boolean {
  if (!free(map, from.col + dCol, from.row + dRow)) return false
  if (dCol !== 0 && dRow !== 0) {
    return free(map, from.col + dCol, from.row) && free(map, from.col, from.row + dRow)
  }
  return true
}

/** Cells reachable from start (start included even if it is an obstacle), via BFS written independently of search.ts. */
function reachableCount(map: GridMap, start: GridCell): number {
  const seen = new Set<string>([`${start.col},${start.row}`])
  const queue: GridCell[] = [start]
  for (let i = 0; i < queue.length; i++) {
    const cell = queue[i]
    for (let dRow = -1; dRow <= 1; dRow++) {
      for (let dCol = -1; dCol <= 1; dCol++) {
        if ((dCol === 0 && dRow === 0) || !canStep(map, cell, dCol, dRow)) continue
        const key = `${cell.col + dCol},${cell.row + dRow}`
        if (seen.has(key)) continue
        seen.add(key)
        queue.push(c(cell.col + dCol, cell.row + dRow))
      }
    }
  }
  return seen.size
}

function expectValidPath(map: GridMap, path: GridCell[], start: GridCell, goal: GridCell) {
  expect(path[0]).toEqual(start)
  expect(path[path.length - 1]).toEqual(goal)
  for (let i = 1; i < path.length; i++) {
    const dCol = path[i].col - path[i - 1].col
    const dRow = path[i].row - path[i - 1].row
    expect(Math.max(Math.abs(dCol), Math.abs(dRow))).toBe(1)
    expect(canStep(map, path[i - 1], dCol, dRow)).toBe(true)
  }
}

describe('heuristicWeight', () => {
  it('maps algorithms to w', () => {
    expect(heuristicWeight(DIJKSTRA)).toBe(0)
    expect(heuristicWeight(ASTAR)).toBe(1)
    expect(heuristicWeight({ algorithm: 'astar', weight: 5 })).toBe(1)
    expect(heuristicWeight({ algorithm: 'weighted-astar', weight: 2.5 })).toBe(2.5)
    expect(heuristicWeight({ algorithm: 'weighted-astar', weight: 1 })).toBe(1)
  })

  it('throws RangeError for an invalid weighted-astar weight', () => {
    const map = createGridMap({ cols: 3, rows: 3, cellSize: 1 })
    for (const weight of [undefined, 0.99, 0, -1, NaN, Infinity]) {
      const options: SearchOptions = { algorithm: 'weighted-astar', weight }
      expect(() => heuristicWeight(options)).toThrow(RangeError)
      expect(() => search(map, c(0, 0), c(2, 2), options)).toThrow(RangeError)
    }
  })
})

describe('search', () => {
  it('returns [start], cost 0, stats {1,1} when start equals goal', () => {
    const map = createGridMap({ cols: 5, rows: 5, cellSize: 1 })
    const start = c(2, 2)
    for (const options of ALL_OPTIONS) {
      const result = search(map, start, c(2, 2), options)
      expect(result).toEqual({ termination: 'found', path: [c(2, 2)], cost: 0, stats: { nodesExpanded: 1, nodesGenerated: 1 } })
      expect(result.path![0]).not.toBe(start)
    }
  })

  it('reports invalid_input with zero stats for out-of-bounds or blocked goal', () => {
    const spec: GridSpec = { cols: 5, rows: 5, cellSize: 1 }
    const map = createGridMap(spec, [c(3, 3)])
    const cases: [GridCell, GridCell][] = [
      [c(-1, 0), c(1, 1)],
      [c(0, 5), c(1, 1)],
      [c(0, 0), c(5, 0)],
      [c(0, 0), c(1.5, 1)],
      [c(0, 0), c(3, 3)],
      [c(3, 3), c(3, 3)],
    ]
    for (const options of ALL_OPTIONS) {
      for (const [start, goal] of cases) {
        expect(search(map, start, goal, options)).toEqual({
          termination: 'invalid_input',
          path: null,
          cost: null,
          stats: { nodesExpanded: 0, nodesGenerated: 0 },
        })
      }
    }
  })

  it('plans away from a start cell that is an obstacle', () => {
    const map = createGridMap({ cols: 5, rows: 5, cellSize: 1 }, [c(0, 0)])
    for (const options of ALL_OPTIONS) {
      const result = search(map, c(0, 0), c(0, 3), options)
      expect(result.termination).toBe('found')
      expect(result.cost).toBe(3)
    }
  })

  it('has exact hand-checked stats on a 1×5 corridor', () => {
    // Each cell has exactly one unvisited neighbor, so every cell is pushed once and popped once.
    const map = createGridMap({ cols: 5, rows: 1, cellSize: 1 })
    for (const options of ALL_OPTIONS) {
      const result = search(map, c(0, 0), c(4, 0), options)
      expect(result.termination).toBe('found')
      expect(result.path).toEqual([c(0, 0), c(1, 0), c(2, 0), c(3, 0), c(4, 0)])
      expect(result.cost).toBe(4)
      expect(result.stats).toEqual({ nodesExpanded: 5, nodesGenerated: 5 })
    }
  })

  it('has exact stats for an unreachable goal in a sealed corridor', () => {
    // 1×5 with a wall at col 2: from col 0 only cols 0..1 are reachable.
    const map = createGridMap({ cols: 5, rows: 1, cellSize: 1 }, [c(2, 0)])
    for (const options of ALL_OPTIONS) {
      expect(search(map, c(0, 0), c(4, 0), options)).toEqual({
        termination: 'no_path',
        path: null,
        cost: null,
        stats: { nodesExpanded: 2, nodesGenerated: 2 },
      })
    }
  })

  it('Dijkstra and A* agree on cost and reachability on seeded random maps', () => {
    let found = 0
    let noPath = 0
    for (const { map, start, goal } of randomScenarios(120)) {
      const d = search(map, start, goal, DIJKSTRA)
      const a = search(map, start, goal, ASTAR)
      expect(a.termination).toBe(d.termination)
      if (d.termination === 'found') {
        expect(a.cost!).toBeCloseTo(d.cost!, 9)
        expectValidPath(map, d.path!, start, goal)
        expectValidPath(map, a.path!, start, goal)
        expect(pathCost(d.path!)).toBeCloseTo(d.cost!, 9)
        expect(pathCost(a.path!)).toBeCloseTo(a.cost!, 9)
        found++
      } else if (d.termination === 'no_path') {
        noPath++
      }
    }
    // Guard against a degenerate generator that never exercises one of the branches.
    expect(found).toBeGreaterThan(30)
    expect(noPath).toBeGreaterThan(0)
  })

  it('Weighted A* stays within w × optimal and returns valid paths', () => {
    let checked = 0
    for (const { map, start, goal } of randomScenarios(120)) {
      const optimal = search(map, start, goal, ASTAR)
      for (const weight of WEIGHTS) {
        const wa = search(map, start, goal, { algorithm: 'weighted-astar', weight })
        expect(wa.termination).toBe(optimal.termination)
        if (optimal.termination !== 'found') continue
        expectValidPath(map, wa.path!, start, goal)
        expect(pathCost(wa.path!)).toBeCloseTo(wa.cost!, 9)
        expect(wa.cost!).toBeGreaterThanOrEqual(optimal.cost! - 1e-9)
        expect(wa.cost!).toBeLessThanOrEqual(weight * optimal.cost! + 1e-9)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(90)
  })

  it('keeps stats consistent on seeded random maps', () => {
    for (const { map, start, goal } of randomScenarios(120)) {
      const cellCount = map.spec.cols * map.spec.rows
      for (const options of ALL_OPTIONS) {
        const { termination, stats } = search(map, start, goal, options)
        if (termination === 'invalid_input') {
          expect(stats).toEqual({ nodesExpanded: 0, nodesGenerated: 0 })
          continue
        }
        expect(stats.nodesExpanded).toBeGreaterThanOrEqual(1)
        expect(stats.nodesGenerated).toBeGreaterThanOrEqual(stats.nodesExpanded)
        expect(stats.nodesExpanded).toBeLessThanOrEqual(cellCount)
      }
    }
  })

  it('expands exactly the reachable component when the goal is unreachable', () => {
    // Pins "stale pops are not counted": without a path every reachable cell is expanded exactly once.
    let checked = 0
    for (const { map, start, goal } of randomScenarios(120)) {
      const result = search(map, start, goal, DIJKSTRA)
      if (result.termination !== 'no_path') continue
      const reachable = reachableCount(map, start)
      for (const options of ALL_OPTIONS) {
        expect(search(map, start, goal, options).stats.nodesExpanded).toBe(reachable)
      }
      checked++
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('A* expands no more nodes than Dijkstra on each seeded random map', () => {
    for (const { map, start, goal } of randomScenarios(120)) {
      const d = search(map, start, goal, DIJKSTRA)
      const a = search(map, start, goal, ASTAR)
      expect(a.stats.nodesExpanded).toBeLessThanOrEqual(d.stats.nodesExpanded)
    }
  })

  it('is deterministic for the same input', () => {
    for (const { map, start, goal } of randomScenarios(30)) {
      for (const options of ALL_OPTIONS) {
        expect(search(map, start, goal, options)).toEqual(search(map, start, goal, options))
      }
    }
  })
})
