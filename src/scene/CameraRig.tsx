import { OrbitControls } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef, type ComponentRef } from 'react'
import { MathUtils, PerspectiveCamera, Vector3 } from 'three'
import { GRID, gridSize } from '../map/coordinates'
import { OBSTACLE_HEIGHT } from './Obstacles'
import { palette } from './palette'

export const CAMERA_FOV = 40 // vertical, degrees
export const CAMERA_NEAR = 0.1

// Default view direction. Portrait screens get a higher, less diagonal view so the grid's
// width (not its diagonal) has to fit, which keeps cells larger on phones. The landscape
// elevation is a little flatter than top-down so the grid's diamond fills wide screens.
const LANDSCAPE_VIEW = { azimuthDeg: 45, elevationDeg: 40 }
const PORTRAIT_VIEW = { azimuthDeg: 0, elevationDeg: 60 }

/*
 * Screen areas covered by the UI overlay (src/ui), in CSS px: top bar, bottom toolbar + hint,
 * and the telemetry panel docked right (280 px + 32 px margin) from Tailwind's xl breakpoint.
 * The default framing fits the grid into the rest of the screen and centers it there.
 */
const UI_INSETS = { top: 56, bottom: 96, right: 312 }
const RIGHT_PANEL_MIN_WIDTH = 1280 // px, Tailwind `xl`
const FIT_MARGIN = 16 // px kept clear between the grid and the UI

const MIN_DISTANCE = 1.8 // m, close enough to inspect the robot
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

// Grid corners on the floor and at obstacle-top height, so blocks on edge cells fit too.
const FIT_POINTS = [0, OBSTACLE_HEIGHT].flatMap((y) =>
  [-1, 1].flatMap((sx) => [-1, 1].map((sz) => new Vector3((sx * GRID_WIDTH) / 2, y, (sz * GRID_DEPTH) / 2))),
)
// Re-centering lets the fit grow, which moves the bounds slightly; a few rounds settle it.
const CENTERING_ROUNDS = 3

interface ScreenSize {
  width: number
  height: number
}

interface ScreenRect {
  left: number
  right: number
  top: number
  bottom: number
}

/** The part of the screen (CSS px) the grid may occupy in the default view. */
function safeArea({ width, height }: ScreenSize): ScreenRect {
  const rightInset = width >= RIGHT_PANEL_MIN_WIDTH ? UI_INSETS.right : 0
  return {
    left: FIT_MARGIN,
    right: width - rightInset - FIT_MARGIN,
    top: UI_INSETS.top + FIT_MARGIN,
    bottom: height - UI_INSETS.bottom - FIT_MARGIN,
  }
}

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

interface Framing {
  direction: Vector3
  /** Camera distance from the orbit target (the grid center). */
  distance: number
  /**
   * Screen-space shift (CSS px) of the projection center, applied with setViewOffset. It moves
   * the picture, not the camera, so orbiting still pivots around the grid center while that
   * center sits in the middle of the screen area the UI leaves free.
   */
  offsetX: number
  offsetY: number
}

/**
 * Largest view of the grid that fits the safe area: binary search on the camera distance,
 * then shift the picture so the grid's on-screen bounds are centered in the safe area.
 */
function fitFraming(size: ScreenSize): Framing {
  const { width, height } = size
  const area = safeArea(size)
  const direction = viewDirection(width / height)
  const probe = new PerspectiveCamera(CAMERA_FOV, width / height, CAMERA_NEAR, 1000)
  const projected = new Vector3()

  const bounds = (distance: number, offsetX: number, offsetY: number): ScreenRect => {
    probe.setViewOffset(width, height, offsetX, offsetY, width, height)
    probe.position.copy(direction).multiplyScalar(distance)
    probe.lookAt(0, 0, 0)
    probe.updateMatrixWorld()
    const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity }
    for (const point of FIT_POINTS) {
      projected.copy(point).project(probe)
      const x = ((projected.x + 1) / 2) * width
      const y = ((1 - projected.y) / 2) * height
      box.left = Math.min(box.left, x)
      box.right = Math.max(box.right, x)
      box.top = Math.min(box.top, y)
      box.bottom = Math.max(box.bottom, y)
    }
    return box
  }

  const fitDistance = (offsetX: number, offsetY: number) => {
    let low = 1
    let high = 200
    for (let i = 0; i < 30; i++) {
      const mid = (low + high) / 2
      const box = bounds(mid, offsetX, offsetY)
      const fits =
        box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.bottom
      if (fits) high = mid
      else low = mid
    }
    return high
  }

  // Start with the grid center in the middle of the safe area, then center the actual bounds
  // (perspective makes the near half of the grid larger than the far half).
  let offsetX = width / 2 - (area.left + area.right) / 2
  let offsetY = height / 2 - (area.top + area.bottom) / 2
  let distance = fitDistance(offsetX, offsetY)
  for (let round = 0; round < CENTERING_ROUNDS; round++) {
    const box = bounds(distance, offsetX, offsetY)
    offsetX += (box.left + box.right) / 2 - (area.left + area.right) / 2
    offsetY += (box.top + box.bottom) / 2 - (area.top + area.bottom) / 2
    distance = fitDistance(offsetX, offsetY)
  }
  return { direction, distance, offsetX, offsetY }
}

/**
 * Orbit camera framed to the grid, plus fog sized to that framing.
 * The default framing is applied once on mount; resizing only updates limits, fog and the
 * picture shift that keeps the grid clear of the UI, so it never snaps away from a view
 * the user has set.
 */
export function CameraRig() {
  // Camera is a renderer-owned Three object; read it via get() where it is mutated.
  const get = useThree((state) => state.get)
  const width = useThree((state) => state.size.width)
  const height = useThree((state) => state.size.height)
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null)

  const framing = useMemo(() => {
    const fit = fitFraming({ width, height })
    const maxDistance = fit.distance * MAX_DISTANCE_FACTOR
    const fogNear = maxDistance + GRID_HALF_DIAGONAL
    const fogFar = fogNear + FOG_RANGE
    return { ...fit, maxDistance, fogNear, fogFar }
  }, [width, height])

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
    if (!(camera instanceof PerspectiveCamera)) return
    camera.far = framing.fogFar + CAMERA_FAR_PADDING
    camera.setViewOffset(width, height, framing.offsetX, framing.offsetY, width, height)
    camera.updateProjectionMatrix()
  }, [get, framing, width, height])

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
