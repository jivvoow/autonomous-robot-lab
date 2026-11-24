import { useCallback, useRef, useState } from 'react'
import { cellToWorld, GRID, worldToCell, type GridCell } from '../map/coordinates'
import { createGridMap, isBlocked, toggleObstacle, type GridMap } from '../map/gridMap'
import { pathCost } from '../pathfinding/aStar'
import type { Pose } from './motion'
import {
  containsCell,
  isRemainingPathValid,
  occupiedCells,
  planRoute,
  replanOrigin,
} from './route'
import type { DriveStatus, SimEvent, SimEventInput, TripStats } from './types'

const ROBOT_START_CELL: GridCell = { col: 9, row: 10 }
const MAX_EVENTS = 8

/** Planned path length in meters. */
export function pathLength(path: readonly GridCell[]): number {
  return pathCost(path) * GRID.cellSize
}

/**
 * Simulation state shared by the scene, the robot controller and the UI:
 * the obstacle map, the goal, the planned route, drive status, trip odometry and events.
 */
export function useSimulation() {
  const [map, setMap] = useState(() => createGridMap(GRID))
  const [goal, setGoal] = useState<GridCell | null>(null)
  const [path, setPath] = useState<GridCell[] | null>(null)
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState<DriveStatus>('idle')
  const [events, setEvents] = useState<SimEvent[]>([])

  // Updated every frame or read synchronously in handlers, so these live in refs.
  const poseRef = useRef<Pose>({ ...cellToWorld(GRID, ROBOT_START_CELL), heading: 0 })
  const tripRef = useRef<TripStats>({ distance: 0, elapsed: 0 })
  const progressRef = useRef(0)
  const reachableRef = useRef(true)
  const startTimeRef = useRef<number | null>(null)
  const eventIdRef = useRef(0)

  const robotCell = () => worldToCell(GRID, poseRef.current) ?? ROBOT_START_CELL

  const log = useCallback((event: SimEventInput) => {
    const now = performance.now() / 1000
    startTimeRef.current ??= now
    const entry = { ...event, id: eventIdRef.current++, time: now - startTimeRef.current } as SimEvent
    setEvents((current) => [entry, ...current].slice(0, MAX_EVENTS))
  }, [])

  /** Plans to `target` and returns the result; keeps a paused robot paused. */
  const plan = useCallback(
    (onMap: GridMap, target: GridCell, keepPaused: boolean) => {
      const origin = replanOrigin(path, progressRef.current, robotCell())
      const result = planRoute(onMap, origin, target)
      reachableRef.current = result.reachable
      progressRef.current = 0
      setPath(result.path)
      setProgress(0)
      if (!result.reachable) setStatus('unreachable')
      else setStatus(keepPaused ? 'paused' : 'moving')
      return result
    },
    [path],
  )

  const setGoalAt = useCallback(
    (cell: GridCell) => {
      if (isBlocked(map, cell)) return
      setGoal(cell)
      tripRef.current = { distance: 0, elapsed: 0 }
      const result = plan(map, cell, false)
      if (result.reachable) log({ kind: 'goal-set', goal: cell, plannedDistance: pathLength(result.path) })
      else log({ kind: 'unreachable', goal: cell })
    },
    [map, plan, log],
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
      if (!(removed || pathBroken || status === 'unreachable')) return

      const wasUnreachable = status === 'unreachable'
      const result = plan(nextMap, goal, status === 'paused')
      if (result.reachable) {
        const plannedDistance = pathLength(result.path)
        if (wasUnreachable) log({ kind: 'goal-set', goal, plannedDistance })
        else log({ kind: 'replanned', plannedDistance })
      } else if (!wasUnreachable) {
        log({ kind: 'unreachable', goal })
      }
    },
    [map, goal, path, status, plan, log],
  )

  const pause = useCallback(() => {
    if (status !== 'moving') return
    setStatus('paused')
    log({ kind: 'paused' })
  }, [status, log])

  const resume = useCallback(() => {
    if (status !== 'paused') return
    setStatus('moving')
    log({ kind: 'resumed' })
  }, [status, log])

  /** Clears the goal. The robot finishes its current cell move so it stops on a cell center. */
  const cancel = useCallback(() => {
    if (!goal) return
    const current = path && progressRef.current < path.length ? path[progressRef.current] : null
    reachableRef.current = false
    progressRef.current = 0
    setGoal(null)
    setPath(current ? [current] : null)
    setProgress(0)
    setStatus('idle')
    log({ kind: 'cancelled' })
  }, [goal, path, log])

  /** Called by the robot controller each time it reaches a waypoint. */
  const reportProgress = useCallback((next: number) => {
    progressRef.current = next
    setProgress(next)
  }, [])

  /** Called by the robot controller when it reaches the last waypoint. */
  const reportRouteComplete = useCallback(() => {
    if (!reachableRef.current) return
    setStatus('arrived')
    const { distance, elapsed } = tripRef.current
    log({ kind: 'arrived', distance, elapsed })
  }, [log])

  return {
    map,
    goal,
    path,
    progress,
    status,
    events,
    poseRef,
    tripRef,
    setGoalAt,
    toggleObstacleAt,
    pause,
    resume,
    cancel,
    reportProgress,
    reportRouteComplete,
  }
}

export type Simulation = ReturnType<typeof useSimulation>
