import { useFrame } from '@react-three/fiber'
import { useMemo, useRef, type RefObject } from 'react'
import type { LineLoop, Mesh } from 'three'
import { cellToWorld, GRID, gridSize, worldToCell } from '../map/coordinates'
import { WINDOW_SIZE } from '../ml/schema'
import type { Pose } from '../simulation/motion'
import { palette } from './palette'

// Between the grid lines / hover highlight (0.002–0.003) and the goal marker (0.005), so the
// goal and the dashed path stay on top of the window.
const FILL_Y = 0.0025
const OUTLINE_Y = 0.0045
// Accent at low opacity: the window is a state signal ("the learned policy sees this much"),
// but must stay well below the path (0.8) and the goal ring (0.9) in the hierarchy.
const OUTLINE_OPACITY = 0.4
const FILL_OPACITY = 0.05

const HALF_EXTENT = (WINDOW_SIZE * GRID.cellSize) / 2
const { width: GRID_WIDTH, depth: GRID_DEPTH } = gridSize(GRID)

interface ObservationWindowProps {
  /** Kinematic robot pose; the window snaps to the cell it is in, not to the smoothed model. */
  poseRef: RefObject<Pose>
}

/**
 * The WINDOW_SIZE × WINDOW_SIZE cells the policy planner observes around the robot's cell.
 * The outline always shows the full window; the faint fill covers only the part on the grid,
 * so the area past the map edge (which the policy reads as obstacle) is visibly "outside".
 */
export function ObservationWindow({ poseRef }: ObservationWindowProps) {
  const outlineRef = useRef<LineLoop>(null)
  const fillRef = useRef<Mesh>(null)

  const outlinePositions = useMemo(
    () =>
      new Float32Array([
        -HALF_EXTENT, 0, -HALF_EXTENT,
        HALF_EXTENT, 0, -HALF_EXTENT,
        HALF_EXTENT, 0, HALF_EXTENT,
        -HALF_EXTENT, 0, HALF_EXTENT,
      ]),
    [],
  )

  useFrame(() => {
    const outline = outlineRef.current
    const fill = fillRef.current
    if (!outline || !fill) return
    const cell = worldToCell(GRID, poseRef.current)
    outline.visible = cell !== null
    fill.visible = cell !== null
    if (!cell) return

    const { x, z } = cellToWorld(GRID, cell)
    outline.position.set(x, OUTLINE_Y, z)

    // Window ∩ grid, as a scaled unit plane.
    const minX = Math.max(x - HALF_EXTENT, -GRID_WIDTH / 2)
    const maxX = Math.min(x + HALF_EXTENT, GRID_WIDTH / 2)
    const minZ = Math.max(z - HALF_EXTENT, -GRID_DEPTH / 2)
    const maxZ = Math.min(z + HALF_EXTENT, GRID_DEPTH / 2)
    fill.position.set((minX + maxX) / 2, FILL_Y, (minZ + maxZ) / 2)
    fill.scale.set(maxX - minX, maxZ - minZ, 1)
  })

  return (
    <>
      <lineLoop ref={outlineRef} visible={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[outlinePositions, 3]} />
        </bufferGeometry>
        <lineBasicMaterial
          color={palette.accent}
          transparent
          opacity={OUTLINE_OPACITY}
          depthWrite={false}
          toneMapped={false}
        />
      </lineLoop>
      <mesh ref={fillRef} visible={false} rotation-x={-Math.PI / 2}>
        <planeGeometry args={[1, 1]} />
        <meshBasicMaterial
          color={palette.accent}
          transparent
          opacity={FILL_OPACITY}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
    </>
  )
}
