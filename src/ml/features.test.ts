import { describe, expect, it } from 'vitest'
import { generateMap } from '../benchmark/mapGenerator'
import type { GridCell } from '../map/coordinates'
import { createGridMap, type GridMap } from '../map/gridMap'
import { costToGoField, optimalActionMask } from './expert'
import {
  actionFromDelta,
  applySymmetry,
  isDiagonal,
  maskSize,
  observe,
  transformAction,
  transformCell,
  transformGoal,
  transformMap,
  transformMask,
  transformWindow,
  validActionMask,
  windowActionMask,
} from './features'
import { ACTIONS, GOAL_DISTANCE_CLIP, GOAL_FEATURES, SYMMETRIES, WINDOW_CELLS, WINDOW_RADIUS, WINDOW_SIZE, type ActionId } from './schema'

const R = WINDOW_RADIUS
const ALL = 0xff

function windowAt(window: Uint8Array, dCol: number, dRow: number): number {
  return window[(dRow + R) * WINDOW_SIZE + (dCol + R)]
}

function bit(...names: string[]): number {
  return names.reduce((mask, name) => mask | (1 << ACTIONS.findIndex((a) => a.name === name)), 0)
}

function seededMap(size: number, density: number, seed: number) {
  const generated = generateMap({ size, cellSizeM: 0.5, density, seed })
  if (generated.status !== 'ok') throw new Error(generated.reason)
  return generated
}

function freeCells(map: GridMap): GridCell[] {
  const cells: GridCell[] = []
  for (let row = 0; row < map.spec.rows; row++) for (let col = 0; col < map.spec.cols; col++) if (map.cells[row * map.spec.cols + col] === 0) cells.push({ col, row })
  return cells
}

describe('observe', () => {
  it('marks outside cells as blocked, copies obstacles and keeps the centre free', () => {
    const map = createGridMap({ cols: 6, rows: 4, cellSize: 0.5 }, [{ col: 1, row: 0 }, { col: 0, row: 0 }])
    const { window } = observe(map, { col: 0, row: 0 }, { col: 5, row: 3 })
    expect(window).toHaveLength(WINDOW_CELLS)
    expect(windowAt(window, 0, 0)).toBe(0) // robot cell is an obstacle here, still 0
    expect(windowAt(window, 1, 0)).toBe(1) // obstacle
    expect(windowAt(window, 2, 0)).toBe(0)
    expect(windowAt(window, -1, 0)).toBe(1) // outside
    expect(windowAt(window, 0, -1)).toBe(1)
    expect(windowAt(window, 5, 3)).toBe(0) // last in-bounds cell
    expect(windowAt(window, 5, 4)).toBe(1) // below the map
    expect(windowAt(window, -R, -R)).toBe(1)
    // 6x4 map with 2 obstacles: free in-window cells = 24 - 2, plus the centre override.
    expect(window.reduce((n, v) => n + (v === 0 ? 1 : 0), 0)).toBe(24 - 2 + 1)
  })

  it('computes goal features per the schema layout', () => {
    const map = createGridMap({ cols: 50, rows: 50, cellSize: 0.5 })
    const { goal } = observe(map, { col: 10, row: 10 }, { col: 13, row: 6 })
    expect(goal).toHaveLength(GOAL_FEATURES)
    expect(goal[0]).toBeCloseTo(3 / 5, 6)
    expect(goal[1]).toBeCloseTo(-4 / 5, 6)
    expect(goal[2]).toBeCloseTo((4 + 3 * (Math.SQRT2 - 1)) / GOAL_DISTANCE_CLIP, 6)
    expect(goal[3]).toBeCloseTo(3 / R, 6)
    expect(goal[4]).toBeCloseTo(-4 / R, 6)
    expect(goal[5]).toBe(1)

    const far = observe(map, { col: 0, row: 0 }, { col: 49, row: 3 }).goal
    expect(far[2]).toBe(1)
    expect(far[3]).toBe(1)
    expect(far[4]).toBeCloseTo(3 / R, 6)
    expect(far[5]).toBe(0)

    const edge = observe(map, { col: 0, row: 0 }, { col: R, row: R }).goal
    expect(edge[5]).toBe(1)
    expect(observe(map, { col: 0, row: 0 }, { col: R + 1, row: 0 }).goal[5]).toBe(0)
  })

  it('gives (0, 0) direction and zero distance on the goal', () => {
    const map = createGridMap({ cols: 5, rows: 5, cellSize: 0.5 })
    expect(Array.from(observe(map, { col: 2, row: 2 }, { col: 2, row: 2 }).goal)).toEqual([0, 0, 0, 0, 0, 1])
  })
})

describe('validActionMask', () => {
  it('allows all 8 moves in open space and only inward moves in a corner', () => {
    const map = createGridMap({ cols: 5, rows: 5, cellSize: 0.5 })
    expect(validActionMask(map, { col: 2, row: 2 })).toBe(ALL)
    expect(validActionMask(map, { col: 0, row: 0 })).toBe(bit('E', 'SE', 'S'))
    expect(validActionMask(map, { col: 4, row: 4 })).toBe(bit('W', 'NW', 'N'))
  })

  it('forbids corner cutting', () => {
    const map = createGridMap({ cols: 5, rows: 5, cellSize: 0.5 }, [{ col: 3, row: 2 }])
    // East blocked; SE and NE pass next to it.
    expect(validActionMask(map, { col: 2, row: 2 })).toBe(ALL & ~bit('E', 'SE', 'NE'))
    // Diagonally touching obstacles block the squeeze between them.
    const pinch = createGridMap({ cols: 3, rows: 3, cellSize: 0.5 }, [{ col: 1, row: 0 }, { col: 0, row: 1 }])
    expect(validActionMask(pinch, { col: 1, row: 1 }) & bit('NW')).toBe(0)
  })

  it('lets a robot standing on an obstacle drive away, like search()', () => {
    const map = createGridMap({ cols: 3, rows: 3, cellSize: 0.5 }, [{ col: 1, row: 1 }])
    expect(validActionMask(map, { col: 1, row: 1 })).toBe(ALL)
  })

  it('equals the mask derived from the observation window alone', () => {
    for (let seed = 0; seed < 10; seed++) {
      const { map } = seededMap(20, 0.3, seed)
      for (let row = 0; row < 20; row++) {
        for (let col = 0; col < 20; col++) {
          const cell = { col, row }
          expect(windowActionMask(observe(map, cell, { col: 0, row: 0 }).window)).toBe(validActionMask(map, cell))
        }
      }
    }
  })
})

describe('symmetries', () => {
  it('permute actions, keep orthogonal/diagonal classes and start with the identity', () => {
    SYMMETRIES.forEach((_, s) => {
      const image = ACTIONS.map((_, a) => transformAction(s, a as ActionId))
      expect(new Set(image).size).toBe(ACTIONS.length)
      image.forEach((b, a) => expect(isDiagonal(b)).toBe(isDiagonal(a as ActionId)))
      for (let mask = 0; mask <= ALL; mask++) expect(maskSize(transformMask(s, mask))).toBe(maskSize(mask))
    })
    expect(ACTIONS.map((_, a) => transformAction(0, a as ActionId))).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(SYMMETRIES.map((s) => s.name)[0]).toBe('id')
  })

  it('maps actions consistently with their deltas', () => {
    SYMMETRIES.forEach((symmetry, s) => {
      ACTIONS.forEach(({ dCol, dRow }, a) => {
        const [c, r] = symmetry.map(dCol, dRow)
        expect(transformAction(s, a as ActionId)).toBe(actionFromDelta(c + 0, r + 0))
      })
    })
  })

  it('rejects invalid indices and masks', () => {
    expect(() => transformAction(8, 0)).toThrow(RangeError)
    expect(() => transformMask(-1, 0)).toThrow(RangeError)
    expect(() => transformMask(0, 256)).toThrow(RangeError)
    expect(() => transformWindow(0, new Uint8Array(3))).toThrow(RangeError)
    expect(() => transformGoal(0, new Float32Array(2))).toThrow(RangeError)
  })

  it('transform the observation exactly like observing the explicitly transformed map', () => {
    const cases = [
      { size: 20, density: 0.2, seed: 1 },
      { size: 20, density: 0.4, seed: 2 },
      { size: 30, density: 0.1, seed: 3 },
    ]
    for (const { size, density, seed } of cases) {
      const { map, goal } = seededMap(size, density, seed)
      const field = costToGoField(map, goal)
      const cells = freeCells(map).filter((_, i) => i % 7 === 0)
      const goals = [goal, { col: 0, row: 0 }, { col: size - 1, row: 3 }]
      SYMMETRIES.forEach((_, s) => {
        const tMap = transformMap(s, map)
        const tGoal = transformCell(s, size, size, goal)
        const tField = costToGoField(tMap, tGoal)
        for (const cell of cells) {
          const tCell = transformCell(s, size, size, cell)
          for (const g of goals) {
            const expected = observe(tMap, tCell, transformCell(s, size, size, g))
            const actual = applySymmetry(s, observe(map, cell, g))
            expect(Array.from(actual.window)).toEqual(Array.from(expected.window))
            // Bit patterns, not just values: the float32 bytes on disk must match.
            expect(Array.from(new Uint32Array(actual.goal.buffer))).toEqual(Array.from(new Uint32Array(expected.goal.buffer)))
          }
          expect(transformMask(s, validActionMask(map, cell))).toBe(validActionMask(tMap, tCell))
          expect(transformMask(s, optimalActionMask(map, cell, field))).toBe(optimalActionMask(tMap, tCell, tField))
          expect(tField[tCell.row * size + tCell.col]).toBeCloseTo(field[cell.row * size + cell.col], 9)
        }
      })
    }
  })

  it('map a move to the move between the transformed cells', () => {
    const size = 9
    SYMMETRIES.forEach((_, s) => {
      ACTIONS.forEach(({ dCol, dRow }, a) => {
        const from = { col: 4, row: 4 }
        const to = { col: 4 + dCol, row: 4 + dRow }
        const tFrom = transformCell(s, size, size, from)
        const tTo = transformCell(s, size, size, to)
        expect(actionFromDelta(tTo.col - tFrom.col, tTo.row - tFrom.row)).toBe(transformAction(s, a as ActionId))
      })
    })
  })

  it('transformMap keeps the obstacle count and swaps the dimensions of non-square maps when needed', () => {
    const map = createGridMap({ cols: 4, rows: 2, cellSize: 0.5 }, [{ col: 3, row: 0 }, { col: 0, row: 1 }])
    SYMMETRIES.forEach(({ name }, s) => {
      const t = transformMap(s, map)
      const swapped = ['rot90', 'rot270', 'transpose', 'antiTranspose'].includes(name)
      expect(t.spec).toEqual(swapped ? { cols: 2, rows: 4, cellSize: 0.5 } : map.spec)
      expect(t.cells.reduce((n, v) => n + v, 0)).toBe(2)
    })
    expect(transformCell(1, 4, 2, { col: 3, row: 0 })).toEqual({ col: 1, row: 3 })
  })
})
