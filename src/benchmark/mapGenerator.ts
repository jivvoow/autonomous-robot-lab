import type { GridCell } from '../map/coordinates'
import { createGridMap, type GridMap } from '../map/gridMap'
import { createRng, randomInt } from './prng'

/*
 * `uniform-random` map generator (MAP_GENERATOR_VERSION 'uniform-random@1' in schema.ts).
 *
 * One partial Fisher–Yates shuffle over the row-major cell indices with a seeded mulberry32:
 * the first round(density × cells) drawn indices become obstacles, the next two are start and
 * goal. Every obstacle set of that size is equally likely, and start/goal are a uniformly drawn
 * ordered pair of distinct free cells. Reachability is NOT filtered: unreachable maps are part
 * of the experiment. Any change to this procedure changes maps for the same seed and must bump
 * MAP_GENERATOR_VERSION.
 */

export interface MapGenerationParams {
  /** Square grid, size × size cells. */
  size: number
  cellSizeM: number
  /** Target obstacle density in [0, 1). */
  density: number
  /** uint32 seed. */
  seed: number
}

export type GeneratedMap =
  | { status: 'ok'; map: GridMap; start: GridCell; goal: GridCell; obstacleCount: number }
  | { status: 'failed'; reason: string }

/** Never throws for bad parameters: returns `failed` with a reason instead. */
export function generateMap(params: MapGenerationParams): GeneratedMap {
  const { size, cellSizeM, density, seed } = params
  if (!Number.isInteger(size) || size < 1) return failed(`size must be a positive integer, got ${size}`)
  if (!Number.isFinite(cellSizeM) || cellSizeM <= 0) return failed(`cellSizeM must be a positive finite number, got ${cellSizeM}`)
  if (!Number.isFinite(density) || density < 0 || density >= 1) return failed(`density must be in [0, 1), got ${density}`)
  if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) return failed(`seed must be an integer in [0, 2^32), got ${seed}`)

  const cellCount = size * size
  const obstacleCount = Math.round(density * cellCount)
  const freeCount = cellCount - obstacleCount
  if (freeCount < 2) return failed(`only ${freeCount} free cell(s) for start and goal (${size}x${size}, density ${density})`)

  const rng = createRng(seed)
  const indices = Array.from({ length: cellCount }, (_, i) => i)
  const draws = obstacleCount + 2
  for (let i = 0; i < draws; i++) {
    const j = i + randomInt(rng, cellCount - i)
    const tmp = indices[i]
    indices[i] = indices[j]
    indices[j] = tmp
  }

  const toCell = (index: number): GridCell => ({ col: index % size, row: Math.floor(index / size) })
  const obstacles = indices.slice(0, obstacleCount).map(toCell)
  const map = createGridMap({ cols: size, rows: size, cellSize: cellSizeM }, obstacles)
  return { status: 'ok', map, start: toCell(indices[obstacleCount]), goal: toCell(indices[obstacleCount + 1]), obstacleCount }
}

function failed(reason: string): GeneratedMap {
  return { status: 'failed', reason }
}
