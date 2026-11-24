import { describe, expect, it } from 'vitest'
import {
  GRID,
  cellToWorld,
  gridSize,
  isInBounds,
  isSameCell,
  worldToCell,
  type GridSpec,
} from './coordinates'

const LAST_COL = GRID.cols - 1
const LAST_ROW = GRID.rows - 1
const HALF_WIDTH = gridSize(GRID).width / 2
const HALF_DEPTH = gridSize(GRID).depth / 2
const EPSILON = 1e-9

describe('gridSize', () => {
  it('is 10 m x 10 m for the default grid', () => {
    expect(gridSize(GRID)).toEqual({ width: 10, depth: 10 })
  })
})

describe('cellToWorld', () => {
  it('places the corner cell centers half a cell inside the grid edges', () => {
    expect(cellToWorld(GRID, { col: 0, row: 0 })).toEqual({ x: -4.75, z: -4.75 })
    expect(cellToWorld(GRID, { col: LAST_COL, row: LAST_ROW })).toEqual({ x: 4.75, z: 4.75 })
    expect(cellToWorld(GRID, { col: LAST_COL, row: 0 })).toEqual({ x: 4.75, z: -4.75 })
    expect(cellToWorld(GRID, { col: 0, row: LAST_ROW })).toEqual({ x: -4.75, z: 4.75 })
  })

  it('maps col to X and row to Z', () => {
    expect(cellToWorld(GRID, { col: 10, row: 0 })).toEqual({ x: 0.25, z: -4.75 })
    expect(cellToWorld(GRID, { col: 0, row: 10 })).toEqual({ x: -4.75, z: 0.25 })
  })
})

describe('cellToWorld -> worldToCell round-trip', () => {
  const cells = [
    { col: 0, row: 0 },
    { col: LAST_COL, row: 0 },
    { col: 0, row: LAST_ROW },
    { col: LAST_COL, row: LAST_ROW },
    { col: 9, row: 9 },
    { col: 10, row: 10 },
    { col: 3, row: 17 },
    { col: 14, row: 6 },
  ]

  it.each(cells)('returns the same cell for (%o)', (cell) => {
    expect(worldToCell(GRID, cellToWorld(GRID, cell))).toEqual(cell)
  })

  it('round-trips every cell of the default grid', () => {
    for (let row = 0; row < GRID.rows; row++) {
      for (let col = 0; col < GRID.cols; col++) {
        expect(worldToCell(GRID, cellToWorld(GRID, { col, row }))).toEqual({ col, row })
      }
    }
  })
})

describe('worldToCell', () => {
  it('includes the min edges of the grid (half-open cells)', () => {
    expect(worldToCell(GRID, { x: -HALF_WIDTH, z: -HALF_DEPTH })).toEqual({ col: 0, row: 0 })
  })

  it('excludes the max edges of the grid', () => {
    expect(worldToCell(GRID, { x: HALF_WIDTH, z: 0 })).toBeNull()
    expect(worldToCell(GRID, { x: 0, z: HALF_DEPTH })).toBeNull()
    expect(worldToCell(GRID, { x: HALF_WIDTH, z: HALF_DEPTH })).toBeNull()
  })

  it('puts points just below the max edges in the last cell', () => {
    expect(worldToCell(GRID, { x: HALF_WIDTH - EPSILON, z: HALF_DEPTH - EPSILON })).toEqual({
      col: LAST_COL,
      row: LAST_ROW,
    })
  })

  it('returns null for points outside the min edges', () => {
    expect(worldToCell(GRID, { x: -HALF_WIDTH - EPSILON, z: 0 })).toBeNull()
    expect(worldToCell(GRID, { x: 0, z: -HALF_DEPTH - EPSILON })).toBeNull()
    expect(worldToCell(GRID, { x: -100, z: -100 })).toBeNull()
  })

  it('returns null for points far outside the max edges', () => {
    expect(worldToCell(GRID, { x: 100, z: 0 })).toBeNull()
  })

  it('assigns points on internal cell boundaries to the higher cell', () => {
    // x = -4.5 is the boundary between col 0 and col 1.
    expect(worldToCell(GRID, { x: -4.5, z: -4.5 })).toEqual({ col: 1, row: 1 })
    // The world origin is the boundary between cells 9 and 10.
    expect(worldToCell(GRID, { x: 0, z: 0 })).toEqual({ col: 10, row: 10 })
    expect(worldToCell(GRID, { x: -EPSILON, z: -EPSILON })).toEqual({ col: 9, row: 9 })
  })
})

describe('isInBounds', () => {
  it('accepts every corner cell', () => {
    expect(isInBounds(GRID, { col: 0, row: 0 })).toBe(true)
    expect(isInBounds(GRID, { col: LAST_COL, row: LAST_ROW })).toBe(true)
  })

  it('rejects negative indices', () => {
    expect(isInBounds(GRID, { col: -1, row: 0 })).toBe(false)
    expect(isInBounds(GRID, { col: 0, row: -1 })).toBe(false)
  })

  it('rejects indices at or beyond the size', () => {
    expect(isInBounds(GRID, { col: GRID.cols, row: 0 })).toBe(false)
    expect(isInBounds(GRID, { col: 0, row: GRID.rows })).toBe(false)
  })

  it('rejects non-integer indices', () => {
    expect(isInBounds(GRID, { col: 0.5, row: 0 })).toBe(false)
    expect(isInBounds(GRID, { col: 0, row: 1.5 })).toBe(false)
    expect(isInBounds(GRID, { col: Number.NaN, row: 0 })).toBe(false)
  })
})

describe('non-square custom spec', () => {
  const spec: GridSpec = { cols: 4, rows: 2, cellSize: 1 }

  it('computes size and cell centers per axis', () => {
    expect(gridSize(spec)).toEqual({ width: 4, depth: 2 })
    expect(cellToWorld(spec, { col: 0, row: 0 })).toEqual({ x: -1.5, z: -0.5 })
    expect(cellToWorld(spec, { col: 3, row: 1 })).toEqual({ x: 1.5, z: 0.5 })
  })

  it('converts world points back using per-axis bounds', () => {
    expect(worldToCell(spec, { x: 1.9, z: 0.9 })).toEqual({ col: 3, row: 1 })
    // x = 1.5 is inside along X but z = 1.5 is beyond the 1 m half-depth.
    expect(worldToCell(spec, { x: 1.5, z: 1.5 })).toBeNull()
    expect(isInBounds(spec, { col: 3, row: 1 })).toBe(true)
    expect(isInBounds(spec, { col: 1, row: 3 })).toBe(false)
  })
})

describe('isSameCell', () => {
  it('compares by value', () => {
    expect(isSameCell({ col: 2, row: 3 }, { col: 2, row: 3 })).toBe(true)
    expect(isSameCell({ col: 2, row: 3 }, { col: 3, row: 2 })).toBe(false)
  })
})
