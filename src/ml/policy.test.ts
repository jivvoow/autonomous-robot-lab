import { describe, expect, it } from 'vitest'
import { createGridMap } from '../map/gridMap'
import { observe, windowActionMask } from './features'
import { createExpertPolicy, createGreedyPolicy, createRandomValidPolicy, greedyScores, maskedArgmax, randomPolicySeed, reconstructGoal } from './policy'
import { ACTIONS, type ActionId } from './schema'

const OPEN = createGridMap({ cols: 60, rows: 60, cellSize: 0.5 })
const ALL = 0xff

function act(policy: ReturnType<typeof createGreedyPolicy>, cell: { col: number; row: number }, goal: { col: number; row: number }, map = OPEN): ActionId {
  const observation = observe(map, cell, goal)
  return policy.act({ observation, validMask: windowActionMask(observation.window), cell })
}

describe('maskedArgmax', () => {
  it('breaks ties toward the lowest action index and respects the mask', () => {
    expect(maskedArgmax([1, 1, 0, 0, 0, 0, 0, 0], ALL)).toBe(0)
    expect(maskedArgmax([1, 1, 0, 0, 0, 0, 0, 0], ALL & ~1)).toBe(1)
    expect(maskedArgmax([9, 0, 0, 0, 0, 0, 0, 2], 1 << 7)).toBe(7)
    expect(maskedArgmax([1, 1 + 1e-12, 0, 0, 0, 0, 0, 0], ALL, 1e-9)).toBe(0)
    expect(maskedArgmax([1, 1 + 1e-12, 0, 0, 0, 0, 0, 0], ALL)).toBe(1)
  })

  it('throws on an empty mask', () => {
    expect(() => maskedArgmax([0, 0, 0, 0, 0, 0, 0, 0], 0)).toThrow(RangeError)
  })
})

describe('greedy baseline (port of ml/train_policy.py)', () => {
  it('reconstructs the goal exactly inside the window and within float32 rounding below the clip', () => {
    const cell = { col: 30, row: 30 }
    for (const [dc, dr] of [[3, -2], [0, 5], [-5, -5], [8, 3], [-12, 20], [0, -25]]) {
      const [c, r] = reconstructGoal(observe(OPEN, cell, { col: cell.col + dc, row: cell.row + dr }).goal)
      expect(Math.abs(c - dc)).toBeLessThan(1e-5)
      expect(Math.abs(r - dr)).toBeLessThan(1e-5)
    }
  })

  it('keeps only the direction beyond the clip distance (length = clip lower bound)', () => {
    const [c, r] = reconstructGoal(observe(OPEN, { col: 0, row: 10 }, { col: 50, row: 10 }).goal)
    expect(c).toBeCloseTo(32, 5)
    expect(r).toBe(0)
  })

  it('moves to the neighbour closest (octile) to the goal; ties to the lower action index', () => {
    const greedy = createGreedyPolicy()
    expect(ACTIONS[act(greedy, { col: 30, row: 30 }, { col: 33, row: 28 })].name).toBe('NE')
    expect(ACTIONS[act(greedy, { col: 30, row: 30 }, { col: 30, row: 40 })].name).toBe('S')
    expect(ACTIONS[act(greedy, { col: 0, row: 10 }, { col: 50, row: 10 })].name).toBe('E')
    // Goal 2 east, 1 south: E → (1, 1) and SE → (1, 0); SE (index 1) is closer.
    expect(ACTIONS[act(greedy, { col: 30, row: 30 }, { col: 32, row: 31 })].name).toBe('SE')
    const scores = greedyScores(observe(OPEN, { col: 30, row: 30 }, { col: 32, row: 30 }).goal)
    // Goal features are float32 (dx = 2/5 rounded), so the reconstructed distance is 1 ± 1e-7.
    expect(scores[0]).toBeCloseTo(-1, 6)
  })

  it('takes the best valid action when the best one is blocked', () => {
    const map = createGridMap({ cols: 10, rows: 10, cellSize: 0.5 }, [{ col: 5, row: 5 }])
    const action = act(createGreedyPolicy(), { col: 4, row: 5 }, { col: 8, row: 5 }, map)
    expect(['NE', 'SE']).not.toContain(ACTIONS[action].name)
    expect(ACTIONS[action].name).not.toBe('E')
  })
})

describe('random_valid', () => {
  it('only picks valid actions, covers all of them and is reproducible per seed', () => {
    const seed = randomPolicySeed(12345)
    const draw = (mask: number) => {
      const policy = createRandomValidPolicy(seed)
      const observation = observe(OPEN, { col: 5, row: 5 }, { col: 9, row: 9 })
      return Array.from({ length: 800 }, () => policy.act({ observation, validMask: mask, cell: { col: 5, row: 5 } }))
    }
    const a = draw(ALL)
    expect(draw(ALL)).toEqual(a)
    expect(new Set(a).size).toBe(8)
    const restricted = draw(0b1010_0010)
    expect(new Set(restricted)).toEqual(new Set([1, 5, 7]))
    expect(randomPolicySeed(1)).not.toBe(randomPolicySeed(2))
  })
})

describe('expert_astar', () => {
  it('follows its path and refuses cells off the path', () => {
    const path = [{ col: 0, row: 0 }, { col: 1, row: 1 }, { col: 2, row: 1 }]
    const expert = createExpertPolicy(10, path)
    const observation = observe(OPEN, path[0], path[2])
    expect(ACTIONS[expert.act({ observation, validMask: ALL, cell: path[0] })].name).toBe('SE')
    expect(ACTIONS[expert.act({ observation, validMask: ALL, cell: path[1] })].name).toBe('E')
    expect(() => expert.act({ observation, validMask: ALL, cell: { col: 5, row: 5 } })).toThrow(/not on its path/)
  })
})
