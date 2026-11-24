import type { ThreeEvent } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import { Object3D, type InstancedMesh } from 'three'
import { cellToWorld, GRID, type GridCell } from '../map/coordinates'
import { palette } from './palette'
import { isDragRelease, isHoverPointer, useCanvasCursor } from './pointer'

export const OBSTACLE_HEIGHT = 0.4 // m
const OBSTACLE_INSET = 0.03 // m per side, so neighbouring blocks read as separate cells
const MAX_OBSTACLES = GRID.cols * GRID.rows

const footprint = GRID.cellSize - OBSTACLE_INSET * 2
const scratch = new Object3D()

interface ObstaclesProps {
  cells: readonly GridCell[]
  /**
   * Clicks on a block report the block's own cell. Without this, a click on a block's top
   * would fall through to the floor cell behind it along the camera ray.
   */
  onCellClick?: (cell: GridCell) => void
}

/** All obstacle blocks in one InstancedMesh; `cells` may change at runtime. */
export function Obstacles({ cells, onCellClick }: ObstaclesProps) {
  const meshRef = useRef<InstancedMesh>(null)
  const setCursor = useCanvasCursor()

  useLayoutEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    const count = Math.min(cells.length, MAX_OBSTACLES)
    for (let i = 0; i < count; i++) {
      const { x, z } = cellToWorld(GRID, cells[i])
      scratch.position.set(x, OBSTACLE_HEIGHT / 2, z)
      scratch.updateMatrix()
      mesh.setMatrixAt(i, scratch.matrix)
    }
    mesh.count = count
    mesh.instanceMatrix.needsUpdate = true
    // Culling and raycasting use the instance bounds, which are stale after moving instances.
    mesh.computeBoundingSphere()
    mesh.computeBoundingBox()
  }, [cells])

  const cellOf = (event: ThreeEvent<MouseEvent | PointerEvent>) =>
    event.instanceId === undefined ? undefined : cells[event.instanceId]

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation()
    if (isDragRelease(event)) return
    const cell = cellOf(event)
    if (cell && onCellClick) onCellClick(cell)
  }

  const handlePointerMove = (event: ThreeEvent<PointerEvent>) => {
    event.stopPropagation()
    if (isHoverPointer(event)) setCursor('pointer')
  }

  const interactive = onCellClick !== undefined

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, MAX_OBSTACLES]}
      castShadow
      receiveShadow
      onClick={interactive ? handleClick : undefined}
      onPointerMove={interactive ? handlePointerMove : undefined}
      onPointerOut={interactive ? () => setCursor('') : undefined}
    >
      <boxGeometry args={[footprint, OBSTACLE_HEIGHT, footprint]} />
      <meshStandardMaterial color={palette.obstacle} roughness={0.85} metalness={0.05} />
    </instancedMesh>
  )
}
