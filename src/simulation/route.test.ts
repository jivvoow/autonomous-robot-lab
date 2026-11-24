import { describe, expect, it } from 'vitest'
import type { GridCell, GridSpec } from '../map/coordinates'
import { createGridMap } from '../map/gridMap'
import {
  containsCell,
  isRemainingPathValid,
  occupiedCells,
  planRoute,
  replanOrigin,
} from './route'

const SPEC: GridSpec = { cols: 6, rows: 6, cellSize: 0.5 }
const c = (col: number, row: number): GridCell => ({ col, row })

// (0,0) → (1,1) diagonal → (2,1) → (3,1)
const PATH = [c(0, 0), c(1, 1), c(2, 1), c(3, 1)]

describe('planRoute', () => {
  it('returns the A* path when the goal is reachable', () => {
    const result = planRoute(createGridMap(SPEC), c(0, 0), c(3, 0))
    expect(result.reachable).toBe(true)
    expect(result.path[0]).toEqual(c(0, 0))
    expect(result.path.at(-1)).toEqual(c(3, 0))
  })

  it('falls back to staying on the origin cell when the goal is walled off', () => {
    const wall = [c(2, 0), c(2, 1), c(2, 2), c(2, 3), c(2, 4), c(2, 5)]
    const result = planRoute(createGridMap(SPEC, wall), c(0, 0), c(4, 4))
    expect(result).toEqual({ path: [c(0, 0)], reachable: false })
  })
})

describe('replanOrigin', () => {
  it('uses the waypoint the robot is driving toward', () => {
    expect(replanOrigin(PATH, 2, c(1, 1))).toEqual(c(2, 1))
  })

  it('uses the robot cell when there is no route or it is finished', () => {
    expect(replanOrigin(null, 0, c(5, 5))).toEqual(c(5, 5))
    expect(replanOrigin(PATH, PATH.length, c(3, 1))).toEqual(c(3, 1))
  })
})

describe('occupiedCells', () => {
  it('is just the robot cell without an active route', () => {
    expect(occupiedCells(null, 0, c(2, 2))).toEqual([c(2, 2)])
    expect(occupiedCells(PATH, PATH.length, c(3, 1))).toEqual([c(3, 1)])
  })

  it('covers both ends of an orthogonal segment', () => {
    const cells = occupiedCells(PATH, 3, c(2, 1))
    expect(containsCell(cells, c(2, 1))).toBe(true)
    expect(containsCell(cells, c(3, 1))).toBe(true)
    expect(cells).toHaveLength(3)
  })

  it('adds the two corner cells on a diagonal segment', () => {
    const cells = occupiedCells(PATH, 1, c(0, 0))
    for (const cell of [c(0, 0), c(1, 1), c(0, 1), c(1, 0)]) {
      expect(containsCell(cells, cell)).toBe(true)
    }
  })
})

describe('isRemainingPathValid', () => {
  it('accepts an unchanged path', () => {
    expect(isRemainingPathValid(createGridMap(SPEC), PATH, 0)).toBe(true)
  })

  it('rejects an obstacle on a remaining cell', () => {
    expect(isRemainingPathValid(createGridMap(SPEC, [c(3, 1)]), PATH, 1)).toBe(false)
  })

  it('ignores obstacles on cells already driven past', () => {
    expect(isRemainingPathValid(createGridMap(SPEC, [c(0, 0)]), PATH, 2)).toBe(true)
  })

  it('rejects a remaining diagonal step that would now cut a corner', () => {
    expect(isRemainingPathValid(createGridMap(SPEC, [c(1, 0)]), PATH, 1)).toBe(false)
    expect(isRemainingPathValid(createGridMap(SPEC, [c(0, 1)]), PATH, 1)).toBe(false)
  })

  it('accepts a finished route', () => {
    expect(isRemainingPathValid(createGridMap(SPEC, [c(2, 2)]), PATH, PATH.length)).toBe(true)
  })
})
