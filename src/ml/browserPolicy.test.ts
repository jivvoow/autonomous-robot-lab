import { describe, expect, it } from 'vitest'
import modelJson from '../../models/policy-mlp-v1.json?raw'
import { createGridMap } from '../map/gridMap'
import { loadPolicyModel } from './mlp'
import { createModelPolicy } from './policy'
import { planWithPolicy } from './browserPolicy'

const policy = createModelPolicy('mlp', loadPolicyModel(JSON.parse(modelJson)))
const spec = { cols: 20, rows: 20, cellSize: 0.5 }

describe('planWithPolicy', () => {
  it('arrives on an open map along a contiguous path and reports the A* reference cost', () => {
    const plan = planWithPolicy(createGridMap(spec), { col: 2, row: 3 }, { col: 15, row: 12 }, policy)
    expect(plan.outcome).toBe('arrived')
    expect(plan.path[0]).toEqual({ col: 2, row: 3 })
    expect(plan.path.at(-1)).toEqual({ col: 15, row: 12 })
    expect(plan.moves).toBe(plan.path.length - 1)
    for (let i = 1; i < plan.path.length; i++) {
      expect(Math.max(Math.abs(plan.path[i].col - plan.path[i - 1].col), Math.abs(plan.path[i].row - plan.path[i - 1].row))).toBe(1)
    }
    // 9 diagonal + 4 straight moves is optimal here.
    expect(plan.referenceCost).toBeCloseTo(9 * Math.SQRT2 + 4, 9)
  })

  it('ends without arriving when the goal is walled off, and the reference is null', () => {
    const wall = Array.from({ length: 20 }, (_, row) => ({ col: 10, row }))
    const plan = planWithPolicy(createGridMap(spec, wall), { col: 2, row: 10 }, { col: 15, row: 10 }, policy)
    expect(plan.outcome).not.toBe('arrived')
    expect(plan.referenceCost).toBeNull()
  })
})
