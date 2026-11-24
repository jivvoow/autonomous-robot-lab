import { describe, expect, it } from 'vitest'
import { isSameCell } from '../map/coordinates'
import { isBlocked, isWalkable, listObstacles } from '../map/gridMap'
import { mapId, snapshotMap } from '../telemetry/mapSnapshot'
import { generateMap, type GeneratedMap } from './mapGenerator'

function ok(result: GeneratedMap) {
  if (result.status !== 'ok') throw new Error(`expected ok, got ${result.reason}`)
  return result
}

describe('generateMap', () => {
  it('places exactly round(density × cells) obstacles and a distinct free start and goal', () => {
    for (const [size, density] of [
      [20, 0.1],
      [20, 0.33],
      [50, 0.2],
      [7, 0.5],
      [10, 0],
    ] as const) {
      for (let seed = 0; seed < 25; seed++) {
        const { map, start, goal, obstacleCount } = ok(generateMap({ size, cellSizeM: 0.5, density, seed }))
        const expected = Math.round(density * size * size)
        expect(obstacleCount).toBe(expected)
        expect(listObstacles(map)).toHaveLength(expected)
        expect(map.spec).toEqual({ cols: size, rows: size, cellSize: 0.5 })
        expect(isWalkable(map, start)).toBe(true)
        expect(isWalkable(map, goal)).toBe(true)
        expect(isSameCell(start, goal)).toBe(false)
      }
    }
  })

  it('is deterministic for a seed and differs between seeds', () => {
    const params = { size: 30, cellSizeM: 0.5, density: 0.25, seed: 123 }
    const a = ok(generateMap(params))
    const b = ok(generateMap(params))
    expect(Array.from(b.map.cells)).toEqual(Array.from(a.map.cells))
    expect(b.start).toEqual(a.start)
    expect(b.goal).toEqual(a.goal)

    const ids = new Set<string>()
    for (let seed = 0; seed < 50; seed++) ids.add(mapId(snapshotMap(ok(generateMap({ ...params, seed })).map)))
    expect(ids.size).toBe(50)
  })

  it('pins the layout of one seed (regression guard for MAP_GENERATOR_VERSION)', () => {
    const { map, start, goal } = ok(generateMap({ size: 6, cellSizeM: 0.5, density: 0.25, seed: 20261124 }))
    // If this changes, maps for existing seeds changed: bump MAP_GENERATOR_VERSION.
    expect(snapshotMap(map).obstacles).toEqual([[3, 0], [0, 1], [2, 1], [0, 2], [5, 2], [1, 3], [5, 3], [0, 4], [0, 5]])
    expect(mapId(snapshotMap(map))).toBe('af522bb4')
    expect(start).toEqual({ col: 2, row: 4 })
    expect(goal).toEqual({ col: 1, row: 1 })
  })

  it('draws start and goal roughly uniformly over free cells', () => {
    // Empty 3x3 map: each of the 9 cells should be the start about 1/9 of the time.
    const counts = new Array(9).fill(0)
    const trials = 9000
    for (let seed = 0; seed < trials; seed++) {
      const { start } = ok(generateMap({ size: 3, cellSizeM: 1, density: 0, seed }))
      counts[start.row * 3 + start.col]++
    }
    for (const count of counts) expect(Math.abs(count - trials / 9)).toBeLessThan(150)
  })

  it('handles the smallest valid maps', () => {
    const tiny = ok(generateMap({ size: 2, cellSizeM: 1, density: 0.5, seed: 1 }))
    expect(listObstacles(tiny.map)).toHaveLength(2)
    expect(isBlocked(tiny.map, tiny.start)).toBe(false)
    expect(isBlocked(tiny.map, tiny.goal)).toBe(false)
  })

  it('fails without throwing on impossible or invalid parameters', () => {
    const base = { size: 10, cellSizeM: 0.5, density: 0.1, seed: 1 }
    const cases = [
      { ...base, size: 1 }, // one cell: no room for distinct start and goal
      { ...base, density: 0.99 }, // 99 obstacles leave 1 free cell
      { ...base, density: 1 },
      { ...base, density: -0.1 },
      { ...base, density: Number.NaN },
      { ...base, size: 0 },
      { ...base, size: 2.5 },
      { ...base, cellSizeM: 0 },
      { ...base, seed: -1 },
    ]
    for (const params of cases) {
      const result = generateMap(params)
      expect(result.status).toBe('failed')
      if (result.status === 'failed') expect(result.reason.length).toBeGreaterThan(0)
    }
    // 98 obstacles leave exactly 2 free cells: still valid.
    expect(generateMap({ ...base, density: 0.98 }).status).toBe('ok')
  })
})
