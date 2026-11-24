import { describe, expect, it } from 'vitest'
import { createGridMap } from '../map/gridMap'
import { mapId, snapshotMap } from './mapSnapshot'

const SPEC = { cols: 20, rows: 20, cellSize: 0.5 }

/** Reference 32-bit FNV-1a, written independently of the implementation. */
function fnv1a(text: string): string {
  let hash = 2166136261n
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte)
    hash = (hash * 16777619n) % 2n ** 32n
  }
  return hash.toString(16).padStart(8, '0')
}

describe('snapshotMap', () => {
  it('lists obstacles as [col, row] in row-major order', () => {
    const map = createGridMap(SPEC, [{ col: 12, row: 6 }, { col: 3, row: 9 }, { col: 12, row: 5 }])
    expect(snapshotMap(map)).toEqual({
      grid_width: 20,
      grid_height: 20,
      cell_size_m: 0.5,
      obstacles: [[12, 5], [12, 6], [3, 9]],
    })
  })
})

describe('mapId', () => {
  it('hashes the canonical string with 32-bit FNV-1a', () => {
    const snapshot = snapshotMap(createGridMap(SPEC, [{ col: 12, row: 5 }, { col: 12, row: 6 }]))
    expect(mapId(snapshot)).toBe(fnv1a('20x20@0.5:12,5;12,6;'))
    expect(mapId(snapshotMap(createGridMap(SPEC)))).toBe(fnv1a('20x20@0.5:'))
    // Known FNV-1a test vector: the empty string hashes to the offset basis.
    expect(fnv1a('')).toBe('811c9dc5')
    expect(fnv1a('a')).toBe('e40c292c')
  })

  it('is 8 hex digits and independent of obstacle insertion order', () => {
    const a = createGridMap(SPEC, [{ col: 1, row: 2 }, { col: 3, row: 4 }])
    const b = createGridMap(SPEC, [{ col: 3, row: 4 }, { col: 1, row: 2 }])
    expect(mapId(snapshotMap(a))).toMatch(/^[0-9a-f]{8}$/)
    expect(mapId(snapshotMap(a))).toBe(mapId(snapshotMap(b)))
  })

  it('changes with obstacles, dimensions and cell size', () => {
    const base = mapId(snapshotMap(createGridMap(SPEC, [{ col: 1, row: 2 }])))
    expect(mapId(snapshotMap(createGridMap(SPEC, [{ col: 2, row: 1 }])))).not.toBe(base)
    expect(mapId(snapshotMap(createGridMap({ ...SPEC, cols: 21 }, [{ col: 1, row: 2 }])))).not.toBe(base)
    expect(mapId(snapshotMap(createGridMap({ ...SPEC, cellSize: 1 }, [{ col: 1, row: 2 }])))).not.toBe(base)
  })
})
