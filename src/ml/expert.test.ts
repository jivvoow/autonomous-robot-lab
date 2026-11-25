import { describe, expect, it } from 'vitest'
import { generateMap } from '../benchmark/mapGenerator'
import { deriveSeed } from '../benchmark/prng'
import { createGridMap } from '../map/gridMap'
import { search } from '../pathfinding/search'
import { COST_EPSILON, costToGoField, expertTrajectory, optimalActionMask } from './expert'
import { actionCost, validActionMask } from './features'
import { ACTIONS, type ActionId } from './schema'

const CONDITIONS = [
  { size: 20, density: 0.05 },
  { size: 20, density: 0.3 },
  { size: 50, density: 0.2 },
  { size: 30, density: 0.4 },
]
const MAPS_PER_CONDITION = 15

function* seededMaps() {
  for (const [ci, { size, density }] of CONDITIONS.entries()) {
    for (let i = 0; i < MAPS_PER_CONDITION; i++) {
      const generated = generateMap({ size, cellSizeM: 0.5, density, seed: deriveSeed(7, ci, i) })
      if (generated.status !== 'ok') throw new Error(generated.reason)
      yield generated
    }
  }
}

describe('costToGoField', () => {
  it('equals the A* and Dijkstra cost at the start, Infinity exactly when there is no path', () => {
    let reachable = 0
    let unreachable = 0
    for (const { map, start, goal } of seededMaps()) {
      const field = costToGoField(map, goal)
      const here = field[start.row * map.spec.cols + start.col]
      const astar = search(map, start, goal, { algorithm: 'astar' })
      const dijkstra = search(map, start, goal, { algorithm: 'dijkstra' })
      if (astar.termination === 'found') {
        reachable++
        expect(Math.abs(here - (astar.cost ?? NaN))).toBeLessThanOrEqual(COST_EPSILON)
        expect(Math.abs(here - (dijkstra.cost ?? NaN))).toBeLessThanOrEqual(COST_EPSILON)
      } else {
        unreachable++
        expect(astar.termination).toBe('no_path')
        expect(here).toBe(Infinity)
      }
      expect(field[goal.row * map.spec.cols + goal.col]).toBe(0)
    }
    // Both branches must actually be exercised (density 0.4 produces unreachable maps).
    expect(reachable).toBeGreaterThan(0)
    expect(unreachable).toBeGreaterThan(0)
  })

  it('agrees with Dijkstra from arbitrary free cells', () => {
    const generated = generateMap({ size: 20, cellSizeM: 0.5, density: 0.25, seed: 99 })
    if (generated.status !== 'ok') throw new Error(generated.reason)
    const { map, goal } = generated
    const field = costToGoField(map, goal)
    for (let index = 0; index < map.cells.length; index += 3) {
      if (map.cells[index] === 1) continue
      const cell = { col: index % 20, row: Math.floor(index / 20) }
      const result = search(map, cell, goal, { algorithm: 'dijkstra' })
      if (result.cost === null) expect(field[index]).toBe(Infinity)
      else expect(Math.abs(field[index] - result.cost)).toBeLessThanOrEqual(COST_EPSILON)
    }
  })

  it('gives an obstacle cell the cost search() reports when starting on it', () => {
    const map = createGridMap({ cols: 5, rows: 5, cellSize: 0.5 }, [{ col: 2, row: 2 }, { col: 2, row: 1 }])
    const goal = { col: 4, row: 2 }
    const field = costToGoField(map, goal)
    const result = search(map, { col: 2, row: 2 }, goal, { algorithm: 'dijkstra' })
    expect(Math.abs(field[2 * 5 + 2] - (result.cost ?? NaN))).toBeLessThanOrEqual(COST_EPSILON)
  })

  it('throws for a goal outside the map or on an obstacle', () => {
    const map = createGridMap({ cols: 3, rows: 3, cellSize: 0.5 }, [{ col: 1, row: 1 }])
    expect(() => costToGoField(map, { col: 3, row: 0 })).toThrow(RangeError)
    expect(() => costToGoField(map, { col: 1, row: 1 })).toThrow(RangeError)
  })
})

describe('optimalActionMask', () => {
  it('is a non-empty subset of the valid mask whose actions lower cost-to-go by exactly their cost', () => {
    // Exhaustive over every free cell of every seeded map. Violations are collected and asserted
    // once: calling expect() per cell × action made this test slow enough to time out under load.
    const violations: string[] = []
    for (const { map, goal } of seededMaps()) {
      const field = costToGoField(map, goal)
      const { cols } = map.spec
      for (let index = 0; index < map.cells.length; index++) {
        if (map.cells[index] === 1) continue
        const cell = { col: index % cols, row: Math.floor(index / cols) }
        const where = `${cols}x${map.spec.rows} cell ${cell.col},${cell.row}`
        const optimal = optimalActionMask(map, cell, field)
        const valid = validActionMask(map, cell)
        if ((optimal & ~valid) !== 0) violations.push(`${where}: optimal not within valid`)
        if (!Number.isFinite(field[index]) || field[index] === 0) {
          if (optimal !== 0) violations.push(`${where}: optimal set should be empty`)
          continue
        }
        if (optimal === 0) violations.push(`${where}: optimal set empty`)
        for (let a = 0; a < ACTIONS.length; a++) {
          const next = (cell.row + ACTIONS[a].dRow) * cols + cell.col + ACTIONS[a].dCol
          const cost = actionCost(a as ActionId)
          if (optimal & (1 << a)) {
            if (Math.abs(field[index] - field[next] - cost) > COST_EPSILON) violations.push(`${where}: action ${a} is not cost-exact`)
          } else if (valid & (1 << a) && !(cost + field[next] > field[index] + COST_EPSILON)) {
            // A valid non-optimal action never beats or ties the optimum.
            violations.push(`${where}: non-optimal action ${a} matches the optimum`)
          }
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('reports both tied first moves on an open map', () => {
    const map = createGridMap({ cols: 5, rows: 5, cellSize: 0.5 })
    const field = costToGoField(map, { col: 4, row: 2 })
    // From (2,1): E then SE, or SE then E, both cost 1 + √2.
    const mask = optimalActionMask(map, { col: 2, row: 1 }, field)
    expect(mask).toBe((1 << 0) | (1 << 1))
  })
})

describe('expertTrajectory', () => {
  it('follows the A* path with every expert action inside the optimal mask', () => {
    let steps = 0
    for (const { map, start, goal } of seededMaps()) {
      const expert = expertTrajectory(map, start, goal)
      if (expert.termination !== 'found') {
        expect(expert.termination).toBe('no_path')
        expect(expert.actions).toBeNull()
        continue
      }
      const field = costToGoField(map, goal)
      expect(expert.actions).toHaveLength(expert.path.length - 1)
      expect(expert.path[0]).toEqual(start)
      expect(expert.path.at(-1)).toEqual(goal)
      let cost = 0
      expert.actions.forEach((action, i) => {
        const cell = expert.path[i]
        expect(optimalActionMask(map, cell, field) & (1 << action)).not.toBe(0)
        expect(expert.path[i + 1]).toEqual({ col: cell.col + ACTIONS[action].dCol, row: cell.row + ACTIONS[action].dRow })
        cost += actionCost(action)
        steps++
      })
      expect(Math.abs(cost - expert.cost)).toBeLessThanOrEqual(COST_EPSILON)
    }
    expect(steps).toBeGreaterThan(100)
  })

  it('handles start = goal, unreachable goals and invalid input distinctly', () => {
    const open = createGridMap({ cols: 3, rows: 3, cellSize: 0.5 })
    const same = expertTrajectory(open, { col: 1, row: 1 }, { col: 1, row: 1 })
    expect(same.termination).toBe('found')
    expect(same.actions).toEqual([])

    const walled = createGridMap({ cols: 3, rows: 3, cellSize: 0.5 }, [{ col: 1, row: 0 }, { col: 1, row: 1 }, { col: 1, row: 2 }])
    expect(expertTrajectory(walled, { col: 0, row: 0 }, { col: 2, row: 2 }).termination).toBe('no_path')
    expect(expertTrajectory(walled, { col: 0, row: 0 }, { col: 1, row: 1 }).termination).toBe('invalid_input')
    expect(expertTrajectory(walled, { col: 0, row: 0 }, { col: 5, row: 0 }).termination).toBe('invalid_input')
  })
})
