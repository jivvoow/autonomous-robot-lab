import { Canvas } from '@react-three/fiber'
import type { ReactNode } from 'react'
import { GRID, gridSize, type GridCell } from '../map/coordinates'
import { CAMERA_FOV, CAMERA_NEAR, CameraRig } from './CameraRig'
import { FloorGrid } from './FloorGrid'
import { GoalMarker } from './GoalMarker'
import { Obstacles } from './Obstacles'
import { PathLine } from './PathLine'
import { palette } from './palette'

// Large enough that its edge is always past the fog end, at any allowed zoom.
const FLOOR_SIZE = 240 // m

const { width: GRID_WIDTH, depth: GRID_DEPTH } = gridSize(GRID)
// Shadow camera covers the grid with a margin for shadows cast from objects near its edge.
const SHADOW_HALF_EXTENT = Math.max(GRID_WIDTH, GRID_DEPTH) / 2 + 1.5
const SHADOW_MAP_SIZE = 2048
const KEY_LIGHT_POSITION: [number, number, number] = [-4, 10, 5]

/** Set once the WebGL renderer and scene exist. */
export const SCENE_READY_MARK = 'robot-lab:scene-ready'

interface SimulationCanvasProps {
  /** False while another view is shown: rendering and the simulation clock stop (frameloop 'never'). */
  active: boolean
  obstacles: readonly GridCell[]
  goal: GridCell | null
  goalReachable: boolean
  path: readonly GridCell[] | null
  /** Index of the path waypoint the robot is driving toward. */
  pathProgress: number
  onCellClick: (cell: GridCell) => void
  /** Dynamic objects (e.g. the robot) mounted inside the scene. */
  children?: ReactNode
}

/**
 * Root of the 3D view. Owns the renderer, camera, lighting and static environment,
 * and renders the grid map state (obstacles, goal) it is given.
 */
export function SimulationCanvas({
  active,
  obstacles,
  goal,
  goalReachable,
  path,
  pathProgress,
  onCellClick,
  children,
}: SimulationCanvasProps) {
  return (
    <Canvas
      frameloop={active ? 'always' : 'never'}
      // User Timing mark so load performance can be measured (DevTools Performance panel, scripts).
      onCreated={() => performance.mark(SCENE_READY_MARK)}
      shadows="percentage"
      dpr={[1, 2]}
      camera={{ fov: CAMERA_FOV, near: CAMERA_NEAR }}
    >
      <color attach="background" args={[palette.background]} />
      <CameraRig />

      <hemisphereLight args={['#b9c7d6', '#05070a', 0.6]} />
      <directionalLight
        position={KEY_LIGHT_POSITION}
        intensity={2.2}
        castShadow
        shadow-mapSize={[SHADOW_MAP_SIZE, SHADOW_MAP_SIZE]}
        shadow-camera-left={-SHADOW_HALF_EXTENT}
        shadow-camera-right={SHADOW_HALF_EXTENT}
        shadow-camera-top={SHADOW_HALF_EXTENT}
        shadow-camera-bottom={-SHADOW_HALF_EXTENT}
        shadow-camera-far={30}
        shadow-bias={-0.0005}
      />
      {/* Cool rim light to separate objects from the dark background */}
      <directionalLight position={[5, 3, -4]} intensity={0.6} color="#a6c4e4" />

      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[FLOOR_SIZE, FLOOR_SIZE]} />
        <meshStandardMaterial color={palette.floor} roughness={0.95} metalness={0} />
      </mesh>

      <FloorGrid onCellClick={onCellClick} />
      <Obstacles cells={obstacles} onCellClick={onCellClick} />
      <PathLine path={path} progress={pathProgress} />
      <GoalMarker cell={goal} reachable={goalReachable} />

      {children}
    </Canvas>
  )
}
