import { describe, expect, it } from 'vitest'
import logregJson from '../../models/policy-logreg-v1.json?raw'
import mlpJson from '../../models/policy-mlp-v1.json?raw'
import { generateMap } from '../benchmark/mapGenerator'
import { deriveSeed } from '../benchmark/prng'
import { createGridMap } from '../map/gridMap'
import { mapId, snapshotMap } from '../telemetry/mapSnapshot'
import { ML_CELL_SIZE_M } from './dataset'
import { stepBudget } from './evalSchema'
import { createSharedPolicies, evaluateEpisode, POLICY_ORDER, type EvalEpisode } from './evaluation'
import { COST_EPSILON, expertTrajectory } from './expert'
import { actionCost, validActionMask } from './features'
import { loadPolicyModel } from './mlp'
import { createGreedyPolicy, type Policy } from './policy'
import { driveCellPath, rollout, unreachableStepBudget } from './rollout'
import type { ActionId } from './schema'

const E = 0 as ActionId
const W = 4 as ActionId
const CORRIDOR = createGridMap({ cols: 10, rows: 1, cellSize: 0.5 })

/** Memoryless E/W shuttle: E on even columns, W on odd ones. */
function shuttle(deterministic: boolean): Policy {
  return { id: deterministic ? 'greedy' : 'random_valid', modelId: null, deterministic, act: ({ cell }) => (cell.col % 2 === 0 ? E : W) }
}

describe('rollout on hand-built maps', () => {
  it('arrives along a straight corridor', () => {
    const run = rollout(CORRIDOR, { col: 0, row: 0 }, { col: 9, row: 0 }, createGreedyPolicy(), { optimalSteps: 9 })
    expect(run.outcome).toBe('arrived')
    expect(run.steps).toBe(9)
    expect(run.pathCost).toBe(9)
    expect(run.optimalMoves).toBe(9)
    expect(run.firstSuboptimalStep).toBeNull()
    expect(run.path.at(-1)).toEqual({ col: 9, row: 0 })
  })

  it('ends a deterministic back-and-forth policy as loop at the first revisit', () => {
    const run = rollout(CORRIDOR, { col: 0, row: 0 }, { col: 9, row: 0 }, shuttle(true), { optimalSteps: 9 })
    expect(run.outcome).toBe('loop')
    expect(run.steps).toBe(2)
    expect(run.path).toEqual([{ col: 0, row: 0 }, { col: 1, row: 0 }, { col: 0, row: 0 }])
    expect(run.optimal).toEqual([true, false])
    expect(run.firstSuboptimalStep).toBe(1)
  })

  it('does not apply the loop rule to a stochastic policy: it runs into the step budget', () => {
    const run = rollout(CORRIDOR, { col: 0, row: 0 }, { col: 9, row: 0 }, shuttle(false), { optimalSteps: 9 })
    expect(run.outcome).toBe('step_limit')
    expect(run.budget).toBe(stepBudget(9))
    expect(run.steps).toBe(stepBudget(9) + 1)
  })

  it('ends as no_valid_action when the start is walled in', () => {
    const ring = [-1, 0, 1].flatMap((dc) => [-1, 0, 1].map((dr) => ({ col: 2 + dc, row: 2 + dr }))).filter((c) => !(c.col === 2 && c.row === 2))
    const map = createGridMap({ cols: 5, rows: 5, cellSize: 0.5 }, ring)
    const run = rollout(map, { col: 2, row: 2 }, { col: 0, row: 0 }, createGreedyPolicy(), { optimalSteps: null })
    expect(run.outcome).toBe('no_valid_action')
    expect(run.steps).toBe(0)
    expect(run.budget).toBe(unreachableStepBudget({ col: 2, row: 2 }, { col: 0, row: 0 }))
  })

  it('checks arrived before the step budget', () => {
    const map = createGridMap({ cols: 2, rows: 1, cellSize: 0.5 })
    expect(rollout(map, { col: 0, row: 0 }, { col: 1, row: 0 }, shuttle(false), { optimalSteps: 1 }).outcome).toBe('arrived')
  })

  it('treats start = goal as arrived without a move', () => {
    const run = rollout(CORRIDOR, { col: 3, row: 0 }, { col: 3, row: 0 }, createGreedyPolicy(), { optimalSteps: 0 })
    expect(run.outcome).toBe('arrived')
    expect(run.steps).toBe(0)
  })

  it('throws (program error) when a policy picks an action outside the valid mask', () => {
    const bad: Policy = { id: 'greedy', modelId: null, deterministic: true, act: () => 6 as ActionId }
    expect(() => rollout(CORRIDOR, { col: 0, row: 0 }, { col: 9, row: 0 }, bad, { optimalSteps: 9 })).toThrow(/not in the valid mask/)
  })

  it('records one decision time per move when a clock is given', () => {
    let t = 0
    const run = rollout(CORRIDOR, { col: 0, row: 0 }, { col: 9, row: 0 }, createGreedyPolicy(), { optimalSteps: 9, clock: () => (t += 0.5) })
    expect(run.decisionMs).toEqual(new Array(9).fill(0.5))
  })
})

describe('driveCellPath', () => {
  it('drives a straight path along the start heading (+Z) its exact length, a single cell zero', () => {
    const spec = { cols: 1, rows: 10, cellSize: 0.5 }
    const straight = driveCellPath(spec, [0, 1, 2, 3].map((row) => ({ col: 0, row })))
    expect(Math.abs(straight.distanceM - 3 * spec.cellSize)).toBeLessThan(1e-9)
    expect(driveCellPath(spec, [{ col: 0, row: 0 }]).distanceM).toBe(0)
  })

  it('drives at least the cell-path length when it has to turn (arcs, never shortcuts below it)', () => {
    const spec = CORRIDOR.spec
    const turned = driveCellPath(spec, [0, 1, 2, 3].map((col) => ({ col, row: 0 })))
    expect(turned.distanceM).toBeGreaterThanOrEqual(3 * spec.cellSize - 1e-9)
    expect(turned.travelTimeS).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------------------------
// Invariants on generated maps with every policy.

const shared = createSharedPolicies({ mlp: loadPolicyModel(JSON.parse(mlpJson)), logreg: loadPolicyModel(JSON.parse(logregJson)) })
const CONDITIONS = [
  { size: 20, density: 0.05 },
  { size: 20, density: 0.3 },
  { size: 50, density: 0.2 },
]
const MAPS = 8

function episodes(): EvalEpisode[] {
  const out: EvalEpisode[] = []
  CONDITIONS.forEach(({ size, density }, ci) => {
    for (let i = 0; i < MAPS; i++) {
      const seed = deriveSeed(987_654, ci, i)
      const g = generateMap({ size, cellSizeM: ML_CELL_SIZE_M, density, seed })
      if (g.status !== 'ok') continue
      const expert = expertTrajectory(g.map, g.start, g.goal)
      out.push({
        split: 'val',
        mapSeed: seed,
        mapId: mapId(snapshotMap(g.map)),
        gridSize: size,
        obstacleDensity: density,
        map: g.map,
        start: g.start,
        goal: g.goal,
        expertPath: expert.termination === 'found' ? expert.path : null,
        optimalCost: expert.termination === 'found' ? expert.cost : null,
      })
    }
  })
  return out
}

describe('rollout invariants on generated maps', () => {
  const all = episodes()

  it('every move is legal, the path is contiguous and the bookkeeping is consistent', () => {
    const policies = [shared.greedy, shared.logreg, shared.mlp]
    for (const ep of all) {
      const optimalSteps = ep.expertPath === null ? null : ep.expertPath.length - 1
      for (const policy of policies) {
        const run = rollout(ep.map, ep.start, ep.goal, policy, { optimalSteps })
        expect(run.path.length).toBe(run.steps + 1)
        expect(run.path[0]).toEqual(ep.start)
        let cost = 0
        run.actions.forEach((a, i) => {
          expect(validActionMask(ep.map, run.path[i]) & (1 << a)).not.toBe(0)
          expect(Math.max(Math.abs(run.path[i + 1].col - run.path[i].col), Math.abs(run.path[i + 1].row - run.path[i].row))).toBe(1)
          cost += actionCost(a)
        })
        expect(run.pathCost).toBe(cost)
        expect(run.optimalMoves).toBeLessThanOrEqual(run.steps)
        expect(run.optimalMoves).toBe(run.optimal.filter(Boolean).length)
        expect(run.steps).toBeLessThanOrEqual(run.budget + 1)
        const last = run.path.at(-1)!
        expect(run.outcome === 'arrived').toBe(last.col === ep.goal.col && last.row === ep.goal.row)
        if (run.outcome === 'arrived') expect(run.pathCost / ep.optimalCost!).toBeGreaterThanOrEqual(1 - 1e-9)
        if (ep.expertPath === null) expect(run.outcome).not.toBe('arrived')
        if (run.outcome === 'loop') {
          const key = (c: { col: number; row: number }) => `${c.col},${c.row}`
          expect(new Set(run.path.slice(0, -1).map(key)).size).toBe(run.steps)
          expect(run.path.slice(0, -1).map(key)).toContain(key(last))
        }
        if (run.optimalMoves === run.steps && run.outcome === 'arrived') expect(Math.abs(run.pathCost - ep.optimalCost!)).toBeLessThanOrEqual(COST_EPSILON * 10)
      }
    }
  })

  it('the expert arrives on every reachable episode with an all-optimal path; unreachable → not_attempted', () => {
    expect(all.length).toBeGreaterThan(0)
    for (const ep of all) {
      const [expert] = evaluateEpisode(ep, shared, { policies: ['expert_astar'] })
      if (ep.expertPath === null) {
        expect(expert.record.end_reason).toBe('not_attempted')
        expect(expert.record.expert_driven_distance_m).toBeNull()
      } else {
        expect(expert.record.end_reason).toBe('arrived')
        expect(expert.record.optimal_moves).toBe(expert.record.steps)
        expect(Math.abs(expert.record.cost_ratio! - 1)).toBeLessThanOrEqual(1e-9)
        expect(expert.record.driven_distance_m).toBe(expert.record.expert_driven_distance_m)
        expect(expert.record.decision_ms_median).toBeNull()
      }
    }
  })

  it('evaluateEpisode is deterministic apart from timing and emits one record per policy', () => {
    for (const ep of all.slice(0, 10)) {
      const a = evaluateEpisode(ep, shared).map((r) => r.record)
      const b = evaluateEpisode(ep, shared).map((r) => r.record)
      expect(a).toEqual(b)
      expect(a.map((r) => r.policy)).toEqual(POLICY_ORDER)
      for (const r of a) {
        expect(r.success).toBe(r.end_reason === 'arrived')
        expect((r.cost_ratio === null) === !r.success).toBe(true)
        expect((r.driven_distance_m === null) === !r.success).toBe(true)
      }
    }
  })
})
