import { useFrame } from '@react-three/fiber'
import { useRef, type RefObject } from 'react'
import type { Group } from 'three'
import { cellToWorld, GRID, type GridCell } from '../map/coordinates'
import { stepToward, type MotionLimits, type Pose } from '../simulation/motion'
import type { TripStats } from '../simulation/types'
import { RobotPlaceholder } from './RobotPlaceholder'

const LIMITS: MotionLimits = { maxSpeed: 1.2, maxTurnRate: 3.5 }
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
}

/** Moves the robot model through the path's cell centers, one waypoint at a time. */
export function RobotController({
  path,
  poseRef,
  tripRef,
  paused,
  onProgress,
  onComplete,
}: RobotControllerProps) {
  const groupRef = useRef<Group>(null)
  const followedPathRef = useRef<readonly GridCell[] | null>(null)
  const nextRef = useRef(0)

  useFrame((_, delta) => {
    const group = groupRef.current
    if (!group) return

    if (followedPathRef.current !== path) {
      followedPathRef.current = path
      nextRef.current = 0
    }

    if (path && nextRef.current < path.length && !paused) {
      const dt = Math.min(delta, MAX_FRAME_DT)
      const before = poseRef.current
      const target = cellToWorld(GRID, path[nextRef.current])
      const step = stepToward(before, target, LIMITS, dt)
      poseRef.current = step.pose
      const moved = Math.hypot(step.pose.x - before.x, step.pose.z - before.z)
      // Count drive time only for frames where the robot actually moved or turned.
      if (moved > 0 || step.pose.heading !== before.heading) {
        tripRef.current.distance += moved
        tripRef.current.elapsed += dt
      }
      if (step.arrived) {
        nextRef.current += 1
        onProgress(nextRef.current)
        if (nextRef.current === path.length) onComplete()
      }
    }

    const pose = poseRef.current
    group.position.set(pose.x, 0, pose.z)
    group.rotation.y = pose.heading
  })

  return (
    <group ref={groupRef}>
      <RobotPlaceholder />
    </group>
  )
}
