import { useFrame } from '@react-three/fiber'
import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { Group } from 'three'
import { cellToWorld, isSameCell, worldToCell, type GridCell } from '../map/coordinates'
import { isBlocked, type GridMap } from '../map/gridMap'
import { stepToward, type MotionLimits, type Pose } from '../simulation/motion'
import type { DriveStatus } from '../simulation/types'
import { RobotPlaceholder } from './RobotPlaceholder'

const LIMITS: MotionLimits = { maxSpeed: 1.2, maxTurnRate: 3.5 }
/** Caps a frame's time step so a backgrounded tab doesn't teleport the robot on return. */
const MAX_FRAME_DT = 0.1
/** How far ahead of its center the robot checks for obstacles: half its scaled length (~0.22 m) plus margin. */
const COLLISION_LOOKAHEAD = 0.26

interface RobotControllerProps {
  map: GridMap
  goal: GridCell | null
  /** Shared, frame-updated pose. Owned by the caller so other systems can read it. */
  poseRef: RefObject<Pose>
  onStatusChange: (status: DriveStatus) => void
}

/**
 * Drives the robot model toward the goal cell in a straight line and stops in front
 * of an obstacle on that line. Obstacle avoidance (A*) is Phase 3.
 */
export function RobotController({ map, goal, poseRef, onStatusChange }: RobotControllerProps) {
  const groupRef = useRef<Group>(null)
  const statusRef = useRef<DriveStatus>('idle')

  const setStatus = useCallback(
    (status: DriveStatus) => {
      if (statusRef.current === status) return
      statusRef.current = status
      onStatusChange(status)
    },
    [onStatusChange],
  )

  useEffect(() => {
    if (goal) setStatus('moving')
  }, [goal, setStatus])

  // Removing the obstacle in the way lets a blocked robot continue.
  useEffect(() => {
    if (statusRef.current === 'blocked') setStatus('moving')
  }, [map, setStatus])

  useFrame((_, delta) => {
    const group = groupRef.current
    if (!group) return
    const pose = poseRef.current

    if (goal && statusRef.current === 'moving') {
      const target = cellToWorld(map.spec, goal)
      const step = stepToward(pose, target, LIMITS, Math.min(delta, MAX_FRAME_DT))
      const moved = step.pose.x !== pose.x || step.pose.z !== pose.z

      if (moved && isPathAheadBlocked(map, step.pose, target)) {
        setStatus('blocked')
      } else {
        poseRef.current = step.pose
        if (step.arrived) setStatus('arrived')
      }
    }

    const current = poseRef.current
    group.position.set(current.x, 0, current.z)
    group.rotation.y = current.heading
  })

  return (
    <group ref={groupRef}>
      <RobotPlaceholder />
    </group>
  )
}

/** True when the point just ahead of the robot (never past the target) is an obstacle cell. */
function isPathAheadBlocked(map: GridMap, pose: Pose, target: { x: number; z: number }): boolean {
  const remaining = Math.hypot(target.x - pose.x, target.z - pose.z)
  const reach = Math.min(COLLISION_LOOKAHEAD, remaining)
  const ahead = {
    x: pose.x + Math.sin(pose.heading) * reach,
    z: pose.z + Math.cos(pose.heading) * reach,
  }
  const aheadCell = worldToCell(map.spec, ahead)
  const ownCell = worldToCell(map.spec, pose)
  if (!aheadCell) return true
  if (ownCell && isSameCell(aheadCell, ownCell)) return false
  return isBlocked(map, aheadCell)
}
