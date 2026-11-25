import { useCallback, useRef, useState } from 'react'
import { cellToWorld, GRID, worldToCell, type GridCell } from '../map/coordinates'
import { createGridMap, isBlocked, listObstacles, toggleObstacle, type GridMap } from '../map/gridMap'
import { pathCost } from '../pathfinding/aStar'
import { buildDataset } from '../telemetry/export'
import { createDriveRecorder, type FrameInput } from '../telemetry/recorder'
import type { DriveDataset } from '../telemetry/schema'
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

/** Compact UTC timestamp for ids and file names, e.g. 20261124T081530Z. */
export function compactTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

/**
 * Simulation state shared by the scene, the robot controller and the UI:
 * the obstacle map, the goal, the planned route, drive status, trip odometry, events,
 * and the manual-drive telemetry recorder.
 */
export function useSimulation() {
  const [map, setMap] = useState(() => createGridMap(GRID))
  const [goal, setGoal] = useState<GridCell | null>(null)
  const [path, setPathState] = useState<GridCell[] | null>(null)
  const [progress, setProgress] = useState(0)
  const [status, setStatusState] = useState<DriveStatus>('idle')
  const [events, setEvents] = useState<SimEvent[]>([])
  /** Route recomputations for the current goal; always moves together with a `replanned` event. */
  const [replanCount, setReplanCount] = useState(0)
  /** Recorded runs in this session (including an active one). */
  const [runCount, setRunCount] = useState(0)
  const [recorder] = useState(() =>
    createDriveRecorder({ source: 'manual', runIdPrefix: `manual-${compactTimestamp(new Date())}` }),
  )

  // Updated every frame or read synchronously in handlers/frame callbacks, so these live in refs.
  const poseRef = useRef<Pose>({ ...cellToWorld(GRID, ROBOT_START_CELL), heading: 0 })
  const tripRef = useRef<TripStats>({ distance: 0, elapsed: 0 })
  const progressRef = useRef(0)
  const pathRef = useRef<GridCell[] | null>(null)
  const reachableRef = useRef(true)
  const statusRef = useRef<DriveStatus>('idle')
  const startTimeRef = useRef<number | null>(null)
  const eventIdRef = useRef(0)

  const setPath = (next: GridCell[] | null) => {
    pathRef.current = next
    setPathState(next)
  }

  const setStatus = (next: DriveStatus) => {
    statusRef.current = next
    setStatusState(next)
  }

  const robotCell = () => worldToCell(GRID, poseRef.current) ?? ROBOT_START_CELL

  /** The current robot state in the recorder's frame format. */
  const frameNow = (frameStatus: DriveStatus = statusRef.current): Omit<FrameInput, 'dt'> => ({
    pose: poseRef.current,
    cumulativeDistanceM: tripRef.current.distance,
    travelTimeS: tripRef.current.elapsed,
    // Same rule as headless runs: null without a plan or once the route is finished.
    currentWaypoint:
      reachableRef.current && pathRef.current && progressRef.current < pathRef.current.length
        ? progressRef.current
        : null,
    status: frameStatus,
  })

  const log = useCallback((event: SimEventInput) => {
    const now = performance.now() / 1000
    startTimeRef.current ??= now
    const entry = { ...event, id: eventIdRef.current++, time: now - startTimeRef.current } as SimEvent
    setEvents((current) => [entry, ...current].slice(0, MAX_EVENTS))
  }, [])

  /** Plans to `target` and returns the result and its origin cell; keeps a paused robot paused. */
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
      return { ...result, origin }
    },
    [path],
  )

  const setGoalAt = useCallback(
    (cell: GridCell) => {
      if (isBlocked(map, cell)) return
      // The previous run (if still going) ends with the odometry it had.
      if (recorder.activeRunId) recorder.endRun('superseded', frameNow())

      const startPose = poseRef.current
      setGoal(cell)
      setReplanCount(0)
      tripRef.current = { distance: 0, elapsed: 0 }
      const result = plan(map, cell, false)
      const plannedDistance = result.reachable ? pathLength(result.path) : null

      recorder.startRun({
        map,
        start: result.origin,
        startPose,
        goal: cell,
        plannedPathLengthM: plannedDistance,
        startedAt: new Date().toISOString(),
      })
      setRunCount((count) => count + 1)

      if (plannedDistance !== null) log({ kind: 'goal-set', goal: cell, plannedDistance })
      else log({ kind: 'unreachable', goal: cell })
    },
    [map, plan, log, recorder],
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

      const result = plan(nextMap, goal, status === 'paused')
      const plannedDistance = result.reachable ? pathLength(result.path) : null
      // Count, log and record in one place so the panel, the log and the dataset always agree.
      setReplanCount((count) => count + 1)
      log({ kind: 'replanned', plannedDistance })
      recorder.recordReplan(plannedDistance)
    },
    [map, goal, path, status, plan, log, recorder],
  )

  /**
   * Removes every obstacle. Like any removal, an active route is replanned (a shorter path may
   * open up), so the replan count, log and recorded run stay consistent with single-cell edits.
   */
  const clearObstacles = useCallback(() => {
    const removed = listObstacles(map).length
    if (removed === 0) return
    const nextMap = createGridMap(map.spec)
    setMap(nextMap)
    log({ kind: 'obstacles-cleared', removed })

    if (!goal || status === 'arrived' || status === 'idle') return
    const result = plan(nextMap, goal, status === 'paused')
    const plannedDistance = result.reachable ? pathLength(result.path) : null
    setReplanCount((count) => count + 1)
    log({ kind: 'replanned', plannedDistance })
    recorder.recordReplan(plannedDistance)
  }, [map, goal, status, plan, log, recorder])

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
    recorder.endRun('cancelled', frameNow('idle'))
    reachableRef.current = false
    progressRef.current = 0
    setGoal(null)
    setPath(current ? [current] : null)
    setProgress(0)
    setStatus('idle')
    log({ kind: 'cancelled' })
  }, [goal, path, log, recorder])

  /** Called by the robot controller each time it reaches a waypoint. */
  const reportProgress = useCallback((next: number) => {
    progressRef.current = next
    setProgress(next)
  }, [])

  /** Called by the robot controller when it reaches the last waypoint. */
  const reportRouteComplete = useCallback(() => {
    if (!reachableRef.current) return
    setStatus('arrived')
    recorder.endRun('arrived', frameNow('arrived'))
    const { distance, elapsed } = tripRef.current
    log({ kind: 'arrived', distance, elapsed })
  }, [log, recorder])

  /** Called by the robot controller every frame, after motion. */
  const reportFrame = useCallback(
    (dt: number) => recorder.recordFrame({ dt, ...frameNow() }),
    [recorder],
  )

  /** Everything recorded this session; an active run is included as `in_progress`. */
  const exportDataset = useCallback(
    (): DriveDataset =>
      buildDataset(
        recorder.snapshot(),
        {
          app_version: __APP_VERSION__,
          git_commit: null,
          node_version: null,
          os: null,
          user_agent: navigator.userAgent,
        },
        new Date().toISOString(),
      ),
    [recorder],
  )

  return {
    map,
    goal,
    path,
    progress,
    status,
    events,
    replanCount,
    runCount,
    poseRef,
    tripRef,
    setGoalAt,
    toggleObstacleAt,
    clearObstacles,
    pause,
    resume,
    cancel,
    reportProgress,
    reportRouteComplete,
    reportFrame,
    exportDataset,
  }
}

export type Simulation = ReturnType<typeof useSimulation>
