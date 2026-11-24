import { OrbitControls } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef, type ComponentRef } from 'react'
import { MathUtils, PerspectiveCamera, Vector3 } from 'three'
import { GRID, gridSize } from '../map/coordinates'
import { palette } from './palette'

export const CAMERA_FOV = 40 // vertical, degrees
export const CAMERA_NEAR = 0.1

// Default view direction. Portrait screens get a higher, less diagonal view so the grid's
// width (not its diagonal) has to fit, which keeps cells larger on phones.
const LANDSCAPE_VIEW = { azimuthDeg: 45, elevationDeg: 50 }
const PORTRAIT_VIEW = { azimuthDeg: 0, elevationDeg: 60 }
// Fraction of the viewport (in NDC, 1 = edge) the grid may reach. Vertical is tighter
// because the UI overlays sit at the top and bottom of the screen.
const FIT_LIMIT_X = 0.92
const FIT_LIMIT_Y = 0.74

const MIN_DISTANCE = 2.5 // m
const MAX_DISTANCE_FACTOR = 1.6 // × fitted distance
const MAX_POLAR_ANGLE = MathUtils.degToRad(82) // keep the camera above the floor
const DAMPING_FACTOR = 0.08
// The default rotate speed swings the view too far for small drags.
const ROTATE_SPEED = 0.6

// Fog starts beyond the farthest grid corner even at max zoom-out, then fades the floor plane.
const FOG_RANGE = 25 // m
const CAMERA_FAR_PADDING = 5 // m beyond the fog end

const { width: GRID_WIDTH, depth: GRID_DEPTH } = gridSize(GRID)
const GRID_HALF_DIAGONAL = Math.hypot(GRID_WIDTH, GRID_DEPTH) / 2
// The grid is centered on the world origin (see src/map/coordinates.ts).
const PAN_LIMIT_X = GRID_WIDTH / 2
const PAN_LIMIT_Z = GRID_DEPTH / 2

const GRID_CORNERS = [
  new Vector3(-GRID_WIDTH / 2, 0, -GRID_DEPTH / 2),
  new Vector3(GRID_WIDTH / 2, 0, -GRID_DEPTH / 2),
  new Vector3(-GRID_WIDTH / 2, 0, GRID_DEPTH / 2),
  new Vector3(GRID_WIDTH / 2, 0, GRID_DEPTH / 2),
]

function viewDirection(aspect: number) {
  const { azimuthDeg, elevationDeg } = aspect < 1 ? PORTRAIT_VIEW : LANDSCAPE_VIEW
  const azimuth = MathUtils.degToRad(azimuthDeg)
  const elevation = MathUtils.degToRad(elevationDeg)
  return new Vector3(
    Math.cos(elevation) * Math.sin(azimuth),
    Math.sin(elevation),
    Math.cos(elevation) * Math.cos(azimuth),
  )
}

/** Smallest camera distance at which every grid corner is inside the fit limits. */
function fitDistance(aspect: number, direction: Vector3) {
  const probe = new PerspectiveCamera(CAMERA_FOV, aspect, CAMERA_NEAR, 1000)
  const projected = new Vector3()
  const fits = (distance: number) => {
    probe.position.copy(direction).multiplyScalar(distance)
    probe.lookAt(0, 0, 0)
    probe.updateMatrixWorld()
    return GRID_CORNERS.every((corner) => {
      projected.copy(corner).project(probe)
      return Math.abs(projected.x) <= FIT_LIMIT_X && Math.abs(projected.y) <= FIT_LIMIT_Y
    })
  }

  let low = 1
  let high = 200
  for (let i = 0; i < 30; i++) {
    const mid = (low + high) / 2
    if (fits(mid)) high = mid
    else low = mid
  }
  return high
}

/**
 * Orbit camera framed to the grid, plus fog sized to that framing.
 * The default framing is applied once on mount; resizing only updates limits and fog,
 * so it never snaps away from a view the user has set.
 */
export function CameraRig() {
  // Camera is a renderer-owned Three object; read it via get() where it is mutated.
  const get = useThree((state) => state.get)
  const aspect = useThree((state) => state.size.width / state.size.height)
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null)

  const framing = useMemo(() => {
    const direction = viewDirection(aspect)
    const distance = fitDistance(aspect, direction)
    const maxDistance = distance * MAX_DISTANCE_FACTOR
    const fogNear = maxDistance + GRID_HALF_DIAGONAL
    const fogFar = fogNear + FOG_RANGE
    return { direction, distance, maxDistance, fogNear, fogFar }
  }, [aspect])

  const framingRef = useRef(framing)
  useLayoutEffect(() => {
    const { direction, distance } = framingRef.current
    const { camera } = get()
    camera.position.copy(direction).multiplyScalar(distance)
    camera.lookAt(0, 0, 0)
    controlsRef.current?.target.set(0, 0, 0)
    controlsRef.current?.update()
  }, [get])

  useLayoutEffect(() => {
    const { camera } = get()
    camera.far = framing.fogFar + CAMERA_FAR_PADDING
    camera.updateProjectionMatrix()
  }, [get, framing])

  // Keep the orbit target over the grid so panning can't lose it; shift the camera by the
  // same amount so the clamp doesn't also change the viewing angle.
  const clampPan = () => {
    const controls = controlsRef.current
    if (!controls) return
    const { target } = controls
    const dx = MathUtils.clamp(target.x, -PAN_LIMIT_X, PAN_LIMIT_X) - target.x
    const dz = MathUtils.clamp(target.z, -PAN_LIMIT_Z, PAN_LIMIT_Z) - target.z
    if (dx === 0 && dz === 0) return
    target.x += dx
    target.z += dz
    const { camera } = get()
    camera.position.x += dx
    camera.position.z += dz
  }

  return (
    <>
      <fog attach="fog" args={[palette.background, framing.fogNear, framing.fogFar]} />
      <OrbitControls
        ref={controlsRef}
        makeDefault
        enableDamping
        dampingFactor={DAMPING_FACTOR}
        rotateSpeed={ROTATE_SPEED}
        screenSpacePanning={false}
        minDistance={MIN_DISTANCE}
        maxDistance={framing.maxDistance}
        maxPolarAngle={MAX_POLAR_ANGLE}
        onChange={clampPan}
      />
    </>
  )
}
