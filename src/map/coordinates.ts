/*
 * Grid ↔ world coordinate convention (single source of truth).
 *
 * - World units are meters on the XZ floor plane (Y is up).
 * - The grid is centered on the world origin.
 * - `col` increases along +X, `row` increases along +Z.
 * - Cell (0, 0) is the min-X / min-Z corner cell.
 * - Cells are half-open: a point exactly on a cell's max edge belongs to the next cell,
 *   so the grid's max-X / max-Z edges lie outside the grid.
 */

export interface GridCell {
  readonly col: number
  readonly row: number
}

export interface GridSpec {
  readonly cols: number
  readonly rows: number
  /** Edge length of one square cell, in meters. */
  readonly cellSize: number
}

/** A point on the floor plane, in meters. */
export interface WorldPoint {
  readonly x: number
  readonly z: number
}

export const GRID: GridSpec = { cols: 20, rows: 20, cellSize: 0.5 }

export function gridSize(spec: GridSpec): { width: number; depth: number } {
  return { width: spec.cols * spec.cellSize, depth: spec.rows * spec.cellSize }
}

export function isInBounds(spec: GridSpec, cell: GridCell): boolean {
  return (
    Number.isInteger(cell.col) &&
    Number.isInteger(cell.row) &&
    cell.col >= 0 &&
    cell.col < spec.cols &&
    cell.row >= 0 &&
    cell.row < spec.rows
  )
}

/** World position of the cell's center. Does not check bounds. */
export function cellToWorld(spec: GridSpec, cell: GridCell): WorldPoint {
  const { width, depth } = gridSize(spec)
  return {
    x: -width / 2 + (cell.col + 0.5) * spec.cellSize,
    z: -depth / 2 + (cell.row + 0.5) * spec.cellSize,
  }
}

/** Cell containing the world point, or `null` if the point lies outside the grid. */
export function worldToCell(spec: GridSpec, point: WorldPoint): GridCell | null {
  const { width, depth } = gridSize(spec)
  const cell = {
    col: Math.floor((point.x + width / 2) / spec.cellSize),
    row: Math.floor((point.z + depth / 2) / spec.cellSize),
  }
  return isInBounds(spec, cell) ? cell : null
}

export function isSameCell(a: GridCell, b: GridCell): boolean {
  return a.col === b.col && a.row === b.row
}
