import { cellToWorld, isInBounds, type GridCell, type GridSpec } from '../map/coordinates'
import type { GridMap } from '../map/gridMap'
import { followPath, ROBOT_LIMITS, type FollowState } from '../simulation/motion'
import { AUTO_DRIVE_DT_S } from '../telemetry/schema'
import { stepBudget, type EpisodeOutcome } from './evalSchema'
import { costToGoField, optimalActionMask } from './expert'
import { actionCost, observe, windowActionMask } from './features'
import type { Policy } from './policy'
import { ACTIONS, type ActionId } from './schema'

/*
 * Episode rollout (src/ml/evalSchema.ts, implemented exactly):
 *   repeat: observe → valid mask from the window (empty → no_valid_action) → act → move, then
 *   check arrived → loop (deterministic policies only: second visit of any cell, the start
 *   included) → step_limit (moves > budget).
 * Each move is scored against the optimal-action set of the state it was taken in (cost-to-go
 * field from the goal, computed once per episode). A policy returning an action outside the
 * valid mask is a program error and throws.
 *
 * driveCellPath() drives a cell path with the shared kinematics (followPath, ROBOT_LIMITS, fixed
 * AUTO_DRIVE_DT_S steps, start heading 0), accumulating distance exactly like driveSim.ts.
 */

/** Robot heading at the start cell (faces +Z), as in driveSim.ts. */
const START_HEADING = 0
/** Safety cap on simulation steps when driving a cell path (≈ 46 h of simulated time at 1/60 s). */
const MAX_DRIVE_STEPS = 10_000_000

export interface RolloutOptions {
  /**
   * A* optimal moves of the episode; the budget is stepBudget(optimalSteps). Null for an
   * unreachable goal: the budget then uses the Chebyshev distance max(|dCol|, |dRow|)
   * (the fewest moves on an obstacle-free grid), see unreachableStepBudget().
   */
  readonly optimalSteps: number | null
  /** costToGoField(map, goal); computed here when omitted. */
  readonly field?: Float64Array
  /** Clock (ms) for per-decision timing; omitted → no timing. */
  readonly clock?: () => number
}

export interface RolloutResult {
  readonly outcome: EpisodeOutcome
  /** Cells visited in order, start first (length steps + 1). */
  readonly path: readonly GridCell[]
  /** actions[i] moves path[i] → path[i + 1]. */
  readonly actions: readonly ActionId[]
  /** optimal[i]: actions[i] was in the optimal-action set of path[i]. */
  readonly optimal: readonly boolean[]
  readonly steps: number
  readonly budget: number
  /** Sum of move costs (1 / √2), added in move order. */
  readonly pathCost: number
  readonly optimalMoves: number
  readonly firstSuboptimalStep: number | null
  /** Wall time of each timed decision (observe + mask + act), ms; empty without a clock. */
  readonly decisionMs: readonly number[]
}

/** Budget for an unreachable goal (no optimal_steps): stepBudget of the obstacle-free minimum move count. */
export function unreachableStepBudget(start: GridCell, goal: GridCell): number {
  return stepBudget(Math.max(Math.abs(goal.col - start.col), Math.abs(goal.row - start.row)))
}

export function rollout(map: GridMap, start: GridCell, goal: GridCell, policy: Policy, options: RolloutOptions): RolloutResult {
  const { spec } = map
  if (!isInBounds(spec, start) || !isInBounds(spec, goal)) throw new RangeError('rollout: start or goal outside the map')
  const { optimalSteps, clock } = options
  if (optimalSteps !== null && (!Number.isInteger(optimalSteps) || optimalSteps < 0)) throw new RangeError(`optimalSteps must be a non-negative integer, got ${optimalSteps}`)
  const budget = optimalSteps === null ? unreachableStepBudget(start, goal) : stepBudget(optimalSteps)
  const field = options.field ?? costToGoField(map, goal)
  if (field.length !== map.cells.length) throw new RangeError('rollout: field size differs from the map')

  const visited = new Uint8Array(map.cells.length)
  const path: GridCell[] = [start]
  const actions: ActionId[] = []
  const optimal: boolean[] = []
  const decisionMs: number[] = []
  let pathCost = 0
  let optimalMoves = 0
  let firstSuboptimalStep: number | null = null
  let cell = start
  visited[start.row * spec.cols + start.col] = 1

  const result = (outcome: EpisodeOutcome): RolloutResult => ({
    outcome,
    path,
    actions,
    optimal,
    steps: actions.length,
    budget,
    pathCost,
    optimalMoves,
    firstSuboptimalStep,
    decisionMs,
  })

  // Degenerate start = goal (the generator never produces it): arrived without a move.
  if (start.col === goal.col && start.row === goal.row) return result('arrived')

  for (;;) {
    const t0 = clock?.()
    const observation = observe(map, cell, goal)
    const validMask = windowActionMask(observation.window)
    if (validMask === 0) return result('no_valid_action')
    const action = policy.act({ observation, validMask, cell })
    if (t0 !== undefined && clock !== undefined) decisionMs.push(clock() - t0)
    if (!Number.isInteger(action) || action < 0 || action >= ACTIONS.length || (validMask & (1 << action)) === 0) {
      throw new Error(`policy ${policy.id} chose action ${action}, not in the valid mask ${validMask} at (${cell.col}, ${cell.row})`)
    }

    const isOptimal = (optimalActionMask(map, cell, field) & (1 << action)) !== 0
    if (isOptimal) optimalMoves++
    else if (firstSuboptimalStep === null) firstSuboptimalStep = actions.length
    optimal.push(isOptimal)
    actions.push(action)
    pathCost += actionCost(action)
    cell = { col: cell.col + ACTIONS[action].dCol, row: cell.row + ACTIONS[action].dRow }
    path.push(cell)

    if (cell.col === goal.col && cell.row === goal.row) return result('arrived')
    const index = cell.row * spec.cols + cell.col
    if (visited[index] === 1 && policy.deterministic) return result('loop')
    visited[index] = 1
    if (actions.length > budget) return result('step_limit')
  }
}

export interface DriveResult {
  /** Distance driven, m (sum of per-step `moved` for active steps, as driveSim.ts). */
  readonly distanceM: number
  /** Simulated drive time, s (dt per active step). */
  readonly travelTimeS: number
  readonly simSteps: number
}

/** Drives `path` (start cell first) with followPath + ROBOT_LIMITS at fixed AUTO_DRIVE_DT_S steps. */
export function driveCellPath(spec: GridSpec, path: readonly GridCell[], dt = AUTO_DRIVE_DT_S): DriveResult {
  if (path.length === 0) throw new RangeError('driveCellPath: empty path')
  let state: FollowState = { pose: { ...cellToWorld(spec, path[0]), heading: START_HEADING }, next: 0 }
  let distanceM = 0
  let travelTimeS = 0
  let simSteps = 0
  while (state.next < path.length) {
    if (simSteps >= MAX_DRIVE_STEPS) throw new Error(`driveCellPath: did not finish within ${MAX_DRIVE_STEPS} steps`)
    const step = followPath(spec, path, state, ROBOT_LIMITS, dt)
    state = step.state
    simSteps++
    if (step.active) {
      distanceM += step.moved
      travelTimeS += dt
    }
  }
  return { distanceM, travelTimeS, simSteps }
}
