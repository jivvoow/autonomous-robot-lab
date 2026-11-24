import { useCallback, useRef, useState } from 'react'
import { cellToWorld, GRID, worldToCell, type GridCell } from '../map/coordinates'
import { createGridMap, isBlocked, toggleObstacle, type GridMap } from '../map/gridMap'
import type { Pose } from './motion'
import {
  containsCell,
  isRemainingPathValid,
  occupiedCells,
  planRoute,
  replanOrigin,
} from './route'
import type { DriveStatus } from './types'

const ROBOT_START_CELL: GridCell = { col: 9, row: 10 }

/**
 * Simulation state shared by the scene, the robot controller and the UI:
 * the obstacle map, the goal, the planned route and the robot's drive status.
 */
export function useSimulation() {
  const [map, setMap] = useState(() => createGridMap(GRID))
  const [goal, setGoal] = useState<GridCell | null>(null)
  const [path, setPath] = useState<GridCell[] | null>(null)
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState<DriveStatus>('idle')

  // Updated every frame or read synchronously in handlers, so these live in refs.
  const poseRef = useRef<Pose>({ ...cellToWorld(GRID, ROBOT_START_CELL), heading: 0 })
  const progressRef = useRef(0)
  const reachableRef = useRef(true)

  const robotCell = () => worldToCell(GRID, poseRef.current) ?? ROBOT_START_CELL

  const plan = useCallback((onMap: GridMap, target: GridCell) => {
    const origin = replanOrigin(path, progressRef.current, robotCell())
    const result = planRoute(onMap, origin, target)
    reachableRef.current = result.reachable
    progressRef.current = 0
    setPath(result.path)
    setProgress(0)
    setStatus(result.reachable ? 'moving' : 'unreachable')
  }, [path])

  const setGoalAt = useCallback(
    (cell: GridCell) => {
      if (isBlocked(map, cell)) return
      setGoal(cell)
      plan(map, cell)
    },
    [map, plan],
  )

  const toggleObstacleAt = useCallback(
    (cell: GridCell) => {
      const occupied = occupiedCells(path, progressRef.current, robotCell())
      if (containsCell(occupied, cell) || (goal && containsCell([goal], cell))) return

      const nextMap = toggleObstacle(map, cell)
      if (nextMap === map) return
      setMap(nextMap)

      if (!goal || status === 'arrived' || status === 'idle') return
      const removed = !isBlocked(nextMap, cell)
      const pathBroken = path !== null && !isRemainingPathValid(nextMap, path, progressRef.current)
      // A removal may open a shorter route or make an unreachable goal reachable.
      if (removed || pathBroken || status === 'unreachable') plan(nextMap, goal)
    },
    [map, goal, path, status, plan],
  )

  /** Called by the robot controller each time it reaches a waypoint. */
  const reportProgress = useCallback((next: number) => {
    progressRef.current = next
    setProgress(next)
  }, [])

  /** Called by the robot controller when it reaches the last waypoint. */
  const reportRouteComplete = useCallback(() => {
    if (reachableRef.current) setStatus('arrived')
  }, [])

  return {
    map,
    goal,
    path,
    progress,
    status,
    poseRef,
    setGoalAt,
    toggleObstacleAt,
    reportProgress,
    reportRouteComplete,
  }
}
