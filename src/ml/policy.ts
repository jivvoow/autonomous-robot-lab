import type { GridCell } from '../map/coordinates'
import { createRng, deriveSeed, randomInt, type Rng } from '../benchmark/prng'
import type { PolicyId } from './evalSchema'
import { actionFromDelta, octileDistance, type Observation } from './features'
import { predictLogits, type LoadedPolicyModel } from './mlp'
import { ACTIONS, GOAL_DISTANCE_CLIP, GOAL_FEATURES, WINDOW_CELLS, WINDOW_RADIUS, FEATURE_LENGTH, type ActionId, type ActionMask } from './schema'

/*
 * Driving policies for episode evaluation (docs/ML_DESIGN.md §6, src/ml/evalSchema.ts).
 *
 * Every policy chooses among the valid actions of the local window (the rollout passes
 * windowActionMask(observation.window)); the caller guarantees the mask is non-empty.
 * - mlp / logreg: argmax of the model logits over valid actions, ties → lowest action index.
 * - greedy: the non-learned baseline of ml/train_policy.py ported line by line (see greedyScores).
 * - random_valid: uniform over valid actions, seeded per episode (lower bound; stochastic).
 * - expert_astar: follows a given A* cell path (reference; uses global information).
 */

/** Same value as GREEDY_TIE_EPS in ml/train_policy.py: greedy ties within this go to the lower index. */
export const GREEDY_TIE_EPS = 1e-9
/** Base seed of the random-valid policy; the episode seed is deriveSeed(base, map_seed). */
export const RANDOM_POLICY_BASE_SEED = 0x5eed_0a11

// Goal feature slots (layout comment in schema.ts).
const GOAL_UX = 0
const GOAL_UY = 1
const GOAL_DIST = 2
const GOAL_DX = 3
const GOAL_DY = 4
const GOAL_IN_WINDOW = 5

export interface DecisionContext {
  readonly observation: Observation
  /** Valid actions from the window; never 0 when act() is called. */
  readonly validMask: ActionMask
  /** Robot cell. Only the expert reference uses it; learned and heuristic policies must not. */
  readonly cell: GridCell
}

export interface Policy {
  readonly id: PolicyId
  /** Model file id for learned policies, else null. */
  readonly modelId: string | null
  /**
   * Deterministic, memoryless policies cannot escape a revisited cell, so a revisit ends the
   * rollout as `loop`; for stochastic policies it does not (evalSchema.ts).
   */
  readonly deterministic: boolean
  act(context: DecisionContext): ActionId
}

/** Index of the best score among `mask`; ties (within eps) → lowest index. Same as argmax_first in train_policy.py. */
export function maskedArgmax(scores: ArrayLike<number>, mask: ActionMask, eps = 0): ActionId {
  let best = -Infinity
  for (let a = 0; a < ACTIONS.length; a++) if ((mask & (1 << a)) !== 0 && scores[a] > best) best = scores[a]
  for (let a = 0; a < ACTIONS.length; a++) if ((mask & (1 << a)) !== 0 && scores[a] >= best - eps) return a as ActionId
  throw new RangeError('maskedArgmax: empty action mask')
}

/** Model input in schema order: window bytes (0/1) then the goal floats. */
export function featureVector(observation: Observation): Float64Array {
  const x = new Float64Array(FEATURE_LENGTH)
  for (let i = 0; i < WINDOW_CELLS; i++) x[i] = observation.window[i]
  for (let i = 0; i < GOAL_FEATURES; i++) x[WINDOW_CELLS + i] = observation.goal[i]
  return x
}

export function createModelPolicy(id: 'mlp' | 'logreg', model: LoadedPolicyModel): Policy {
  return {
    id,
    modelId: model.modelId,
    deterministic: true,
    act: ({ observation, validMask }) => maskedArgmax(predictLogits(model, featureVector(observation)), validMask),
  }
}

/**
 * Relative goal (dCol, dRow) recovered from the goal features — reconstruct_goal() in
 * ml/train_policy.py, same operations in the same order:
 * - inWindow: (dx·R, dy·R) is exact;
 * - else the unit vector gives the direction and length = min(dist, 1)·CLIP / octile(u); when the
 *   goal is ≥ CLIP away (dist = 1) this length is only the lower bound CLIP (an approximation).
 */
export function reconstructGoal(goal: ArrayLike<number>): [number, number] {
  const ux = goal[GOAL_UX]
  const uy = goal[GOAL_UY]
  const unitOctile = octileDistance(ux, uy)
  const length = unitOctile > 0 ? (Math.min(goal[GOAL_DIST], 1) * GOAL_DISTANCE_CLIP) / unitOctile : 0
  if (goal[GOAL_IN_WINDOW] === 1) return [goal[GOAL_DX] * WINDOW_RADIUS, goal[GOAL_DY] * WINDOW_RADIUS]
  return [length * ux, length * uy]
}

/** greedy_scores(): negated octile distance to the reconstructed goal after each action. */
export function greedyScores(goal: ArrayLike<number>): Float64Array {
  const [dCol, dRow] = reconstructGoal(goal)
  const scores = new Float64Array(ACTIONS.length)
  for (let a = 0; a < ACTIONS.length; a++) scores[a] = -octileDistance(dCol - ACTIONS[a].dCol, dRow - ACTIONS[a].dRow)
  return scores
}

export function createGreedyPolicy(): Policy {
  return {
    id: 'greedy',
    modelId: null,
    deterministic: true,
    act: ({ observation, validMask }) => maskedArgmax(greedyScores(observation.goal), validMask, GREEDY_TIE_EPS),
  }
}

/** The k-th (0-based) set bit of mask. */
function nthAction(mask: ActionMask, k: number): ActionId {
  let seen = 0
  for (let a = 0; a < ACTIONS.length; a++) {
    if ((mask & (1 << a)) === 0) continue
    if (seen === k) return a as ActionId
    seen++
  }
  throw new RangeError(`mask ${mask} has fewer than ${k + 1} actions`)
}

function popcount(mask: ActionMask): number {
  let count = 0
  for (let m = mask; m !== 0; m &= m - 1) count++
  return count
}

/** Uniform over valid actions. Use one instance per episode (episodeSeed fixes its whole stream). */
export function createRandomValidPolicy(episodeSeed: number): Policy {
  const rng: Rng = createRng(episodeSeed)
  return {
    id: 'random_valid',
    modelId: null,
    deterministic: false,
    act: ({ validMask }) => nthAction(validMask, randomInt(rng, popcount(validMask))),
  }
}

export function randomPolicySeed(mapSeed: number): number {
  return deriveSeed(RANDOM_POLICY_BASE_SEED, mapSeed)
}

/** Follows a precomputed A* cell path (start → goal). Throws if asked to act off the path. */
export function createExpertPolicy(cols: number, path: readonly GridCell[]): Policy {
  const next = new Map<number, ActionId>()
  for (let i = 0; i + 1 < path.length; i++) {
    const action = actionFromDelta(path[i + 1].col - path[i].col, path[i + 1].row - path[i].row)
    if (action === null) throw new RangeError(`expert path step ${i} is not a single-cell move`)
    next.set(path[i].row * cols + path[i].col, action)
  }
  return {
    id: 'expert_astar',
    modelId: null,
    deterministic: true,
    act: ({ cell }) => {
      const action = next.get(cell.row * cols + cell.col)
      if (action === undefined) throw new Error(`expert policy asked to act at (${cell.col}, ${cell.row}), which is not on its path`)
      return action
    },
  }
}
