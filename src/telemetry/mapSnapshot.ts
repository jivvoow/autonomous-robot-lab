import { listObstacles, type GridMap } from '../map/gridMap'
import type { MapSnapshot } from './schema'

const FNV_OFFSET_BASIS = 0x811c9dc5
const FNV_PRIME = 0x01000193

/** Map dimensions and obstacle cells as [col, row] in row-major order. */
export function snapshotMap(map: GridMap): MapSnapshot {
  return {
    grid_width: map.spec.cols,
    grid_height: map.spec.rows,
    cell_size_m: map.spec.cellSize,
    obstacles: listObstacles(map).map((cell) => [cell.col, cell.row] as const),
  }
}

/**
 * Deterministic 8-hex-digit id of a map: 32-bit FNV-1a over
 * `"{w}x{h}@{cell}:" + "col,row;"` per obstacle in row-major order (docs/DATA_SCHEMA.md).
 * The canonical string is ASCII, so hashing UTF-16 code units equals hashing its bytes.
 */
export function mapId(snapshot: MapSnapshot): string {
  // Sort defensively so a hand-built snapshot hashes the same as one from snapshotMap.
  const obstacles = [...snapshot.obstacles].sort((a, b) => a[1] - b[1] || a[0] - b[0])
  let text = `${snapshot.grid_width}x${snapshot.grid_height}@${snapshot.cell_size_m}:`
  for (const [col, row] of obstacles) text += `${col},${row};`

  let hash = FNV_OFFSET_BASIS
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, FNV_PRIME)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
