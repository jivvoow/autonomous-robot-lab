import { useFrame } from '@react-three/fiber'
import { useRef } from 'react'
import type { Mesh, MeshBasicMaterial } from 'three'
import { cellToWorld, GRID, type GridCell } from '../map/coordinates'
import { palette } from './palette'

const MARKER_Y = 0.005 // above grid lines and hover highlight
const RING_OUTER = GRID.cellSize * 0.38
const RING_INNER = RING_OUTER * 0.72
const DOT_RADIUS = GRID.cellSize * 0.07
const RING_OPACITY = 0.9
const RING_SEGMENTS = 48

const PULSE_PERIOD = 1.8 // s
const PULSE_MAX_SCALE = 1.6
const PULSE_OPACITY = 0.45

const prefersReducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

interface GoalMarkerProps {
  cell: GridCell | null
  /** False when no path to the goal exists; the marker switches to the warning color. */
  reachable: boolean
}

export function GoalMarker({ cell, reachable }: GoalMarkerProps) {
  if (!cell) return null
  const color = reachable ? palette.accent : palette.warn
  const { x, z } = cellToWorld(GRID, cell)
  return (
    <group position={[x, MARKER_Y, z]} rotation-x={-Math.PI / 2}>
      <mesh>
        <ringGeometry args={[RING_INNER, RING_OUTER, RING_SEGMENTS]} />
        <meshBasicMaterial
          color={color}
          transparent
          opacity={RING_OPACITY}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
      <mesh>
        <circleGeometry args={[DOT_RADIUS, RING_SEGMENTS / 2]} />
        <meshBasicMaterial color={color} toneMapped={false} />
      </mesh>
      {!prefersReducedMotion && <PulseRing color={color} />}
    </group>
  )
}

/** Decorative ring that expands and fades out from the marker, on a loop. */
function PulseRing({ color }: { color: string }) {
  const meshRef = useRef<Mesh>(null)
  const materialRef = useRef<MeshBasicMaterial>(null)

  useFrame(({ clock }) => {
    const mesh = meshRef.current
    const material = materialRef.current
    if (!mesh || !material) return
    const t = (clock.elapsedTime % PULSE_PERIOD) / PULSE_PERIOD
    mesh.scale.setScalar(1 + t * (PULSE_MAX_SCALE - 1))
    material.opacity = PULSE_OPACITY * (1 - t)
  })

  return (
    <mesh ref={meshRef}>
      <ringGeometry args={[RING_INNER, RING_OUTER, RING_SEGMENTS]} />
      <meshBasicMaterial
        ref={materialRef}
        color={color}
        transparent
        opacity={PULSE_OPACITY}
        depthWrite={false}
        toneMapped={false}
      />
    </mesh>
  )
}
