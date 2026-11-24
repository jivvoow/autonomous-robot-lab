import { useFrame } from '@react-three/fiber'
import { useRef, type RefObject } from 'react'
import type { Group } from 'three'
import { GRID, type GridCell } from '../map/coordinates'
import { followPath, ROBOT_LIMITS, type Pose } from '../simulation/motion'
import type { TripStats } from '../simulation/types'
import { displayPoseAt, smoothDisplayPose, type DisplayPose } from './displaySmoothing'
import { RobotPlaceholder } from './RobotPlaceholder'

/** Caps a frame's time step so a backgrounded tab doesn't teleport the robot on return. */
const MAX_FRAME_DT = 0.1

interface RobotControllerProps {
  /** Planned cell path; a new array instance restarts following from its first waypoint. */
  path: readonly GridCell[] | null
  /** Shared, frame-updated pose. Owned by the caller so other systems can read it. */
  poseRef: RefObject<Pose>
  /** Trip odometry, accumulated here while driving. */
  tripRef: RefObject<TripStats>
  /** Holds the robot in place without dropping the route. */
  paused: boolean
  onProgress: (next: number) => void
  onComplete: () => void
  /** Called once per frame after motion is applied, with the (capped) simulation time step. */
  onFrame?: (dt: number) => void
}

/** Moves the robot model through the path's cell centers, one waypoint at a time. */
export function RobotController({
  path,
  poseRef,
  tripRef,
  paused,
  onProgress,
  onComplete,
  onFrame,
}: RobotControllerProps) {
  const groupRef = useRef<Group>(null)
  const followedPathRef = useRef<readonly GridCell[] | null>(null)
  const nextRef = useRef(0)
  // What the 3D model shows: a smoothed copy of poseRef. Presentation only — telemetry and
  // recorded data read the kinematic pose in poseRef, never this one.
  const displayRef = useRef<DisplayPose | null>(null)
  const drivingRef = useRef(false)

  useFrame((_, delta) => {
    const group = groupRef.current
    if (!group) return
    const dt = Math.min(delta, MAX_FRAME_DT)

    if (followedPathRef.current !== path) {
      followedPathRef.current = path
      nextRef.current = 0
    }

    let reachedWaypoint = false
    if (path && !paused) {
      const step = followPath(GRID, path, { pose: poseRef.current, next: nextRef.current }, ROBOT_LIMITS, dt)
      poseRef.current = step.state.pose
      nextRef.current = step.state.next
      reachedWaypoint = step.reachedWaypoint
      // Drive time counts only frames where the robot actually moved or turned.
      if (step.active) {
        tripRef.current.distance += step.moved
        tripRef.current.elapsed += dt
      }
    }

    drivingRef.current = path !== null && !paused && nextRef.current < path.length
    const display = smoothDisplayPose(displayRef.current ?? displayPoseAt(poseRef.current), poseRef.current, dt)
    displayRef.current = display
    group.position.set(display.x, 0, display.z)
    group.rotation.y = display.heading
    // Report the frame before waypoint/arrival callbacks so anything they record
    // (e.g. the end of a run) already includes this frame's time step.
    onFrame?.(dt)

    if (path && reachedWaypoint) {
      onProgress(nextRef.current)
      if (nextRef.current === path.length) onComplete()
    }
  })

  return (
    <group ref={groupRef}>
      <RobotPlaceholder drivingRef={drivingRef} />
    </group>
  )
}
