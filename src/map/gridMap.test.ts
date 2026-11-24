import { describe, expect, it } from 'vitest'
import type { GridSpec } from './coordinates'
import {
  createGridMap,
  isBlocked,
  isWalkable,
  listObstacles,
  setObstacle,
  toggleObstacle,
} from './gridMap'

const SPEC: GridSpec = { cols: 4, rows: 3, cellSize: 1 }

describe('createGridMap', () => {
  it('creates an empty map with every in-bounds cell walkable', () => {
    const map = createGridMap(SPEC)
    expect(map.spec).toBe(SPEC)
    expect(listObstacles(map)).toEqual([])
    for (let row = 0; row < SPEC.rows; row++) {
      for (let col = 0; col < SPEC.cols; col++) {
        expect(isWalkable(map, { col, row })).toBe(true)
        expect(isBlocked(map, { col, row })).toBe(false)
      }
    }
  })

  it('places obstacles, collapsing duplicates and ignoring out-of-bounds cells', () => {
    const map = createGridMap(SPEC, [
      { col: 1, row: 1 },
      { col: 1, row: 1 },
      { col: 3, row: 2 },
      { col: -1, row: 0 },
      { col: 4, row: 0 },
      { col: 0, row: 3 },
      { col: 0.5, row: 0 },
    ])
    expect(listObstacles(map)).toEqual([
      { col: 1, row: 1 },
      { col: 3, row: 2 },
    ])
  })

  it('accepts any iterable of cells', () => {
    function* cells() {
      yield { col: 0, row: 0 }
      yield { col: 2, row: 1 }
    }
    expect(listObstacles(createGridMap(SPEC, cells()))).toEqual([
      { col: 0, row: 0 },
      { col: 2, row: 1 },
    ])
  })
})

describe('isBlocked / isWalkable', () => {
  const map = createGridMap(SPEC, [{ col: 2, row: 0 }])

  it('reports obstacle cells as blocked', () => {
    expect(isBlocked(map, { col: 2, row: 0 })).toBe(true)
    expect(isWalkable(map, { col: 2, row: 0 })).toBe(false)
  })

  it('treats free cells on the map boundary as walkable', () => {
    for (const cell of [
      { col: 0, row: 0 },
      { col: 3, row: 0 },
      { col: 0, row: 2 },
      { col: 3, row: 2 },
    ]) {
      expect(isWalkable(map, cell)).toBe(true)
      expect(isBlocked(map, cell)).toBe(false)
    }
  })

  it('treats cells outside the map as blocked', () => {
    for (const cell of [
      { col: -1, row: 0 },
      { col: 0, row: -1 },
      { col: 4, row: 0 },
      { col: 0, row: 3 },
      { col: 1.5, row: 1 },
    ]) {
      expect(isBlocked(map, cell)).toBe(true)
      expect(isWalkable(map, cell)).toBe(false)
    }
  })
})

describe('setObstacle', () => {
  it('adds and removes an obstacle', () => {
    const empty = createGridMap(SPEC)
    const withObstacle = setObstacle(empty, { col: 1, row: 2 }, true)
    expect(isBlocked(withObstacle, { col: 1, row: 2 })).toBe(true)

    const cleared = setObstacle(withObstacle, { col: 1, row: 2 }, false)
    expect(isBlocked(cleared, { col: 1, row: 2 })).toBe(false)
    expect(listObstacles(cleared)).toEqual([])
  })

  it('does not mutate the original map', () => {
    const original = createGridMap(SPEC, [{ col: 0, row: 0 }])
    const added = setObstacle(original, { col: 3, row: 1 }, true)
    const removed = setObstacle(original, { col: 0, row: 0 }, false)

    expect(added).not.toBe(original)
    expect(removed).not.toBe(original)
    expect(listObstacles(original)).toEqual([{ col: 0, row: 0 }])
    expect(listObstacles(added)).toEqual([
      { col: 0, row: 0 },
      { col: 3, row: 1 },
    ])
    expect(listObstacles(removed)).toEqual([])
  })

  it('returns the same instance when nothing changes', () => {
    const map = createGridMap(SPEC, [{ col: 1, row: 1 }])
    expect(setObstacle(map, { col: 1, row: 1 }, true)).toBe(map)
    expect(setObstacle(map, { col: 2, row: 2 }, false)).toBe(map)
  })

  it('returns the same instance for out-of-bounds cells', () => {
    const map = createGridMap(SPEC)
    expect(setObstacle(map, { col: -1, row: 0 }, true)).toBe(map)
    expect(setObstacle(map, { col: 4, row: 0 }, true)).toBe(map)
    expect(setObstacle(map, { col: 0, row: 3 }, true)).toBe(map)
    expect(setObstacle(map, { col: 0.5, row: 0 }, true)).toBe(map)
  })
})

describe('toggleObstacle', () => {
  it('flips a cell between free and blocked', () => {
    const empty = createGridMap(SPEC)
    const blocked = toggleObstacle(empty, { col: 2, row: 1 })
    expect(isBlocked(blocked, { col: 2, row: 1 })).toBe(true)
    expect(isBlocked(empty, { col: 2, row: 1 })).toBe(false)

    const freed = toggleObstacle(blocked, { col: 2, row: 1 })
    expect(isBlocked(freed, { col: 2, row: 1 })).toBe(false)
    expect(isBlocked(blocked, { col: 2, row: 1 })).toBe(true)
  })

  it('returns the same instance for out-of-bounds cells', () => {
    const map = createGridMap(SPEC)
    expect(toggleObstacle(map, { col: 0, row: -1 })).toBe(map)
    expect(toggleObstacle(map, { col: 4, row: 2 })).toBe(map)
  })
})

describe('listObstacles', () => {
  it('lists obstacles in row-major order regardless of insertion order', () => {
    const map = createGridMap(SPEC, [
      { col: 3, row: 2 },
      { col: 0, row: 1 },
      { col: 2, row: 0 },
      { col: 1, row: 2 },
      { col: 3, row: 1 },
    ])
    expect(listObstacles(map)).toEqual([
      { col: 2, row: 0 },
      { col: 0, row: 1 },
      { col: 3, row: 1 },
      { col: 1, row: 2 },
      { col: 3, row: 2 },
    ])
  })
})
