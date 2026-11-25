import { describe, expect, it } from 'vitest'
import modelJson from '../../models/policy-mlp-v1.json?raw'
import mlpEpisodesCsv from '../../ml/eval/val/episodes-mlp.csv?raw'
import valEpisodesCsv from '../../data/ml/ml-v1/val/episodes.csv?raw'
import { generateMap } from '../benchmark/mapGenerator'
import { parseCsv } from '../benchmark/export'
import { pathCost } from '../pathfinding/aStar'
import { planRoute } from '../simulation/route'
import { mapId, snapshotMap } from '../telemetry/mapSnapshot'
import { planWithPolicy } from './browserPolicy'
import { ML_CELL_SIZE_M } from './dataset'
import { loadPolicyModel } from './mlp'
import { createModelPolicy } from './policy'

/*
 * The Simulation view plans with planWithPolicy (MLP) and planRoute (A*). Both must reproduce the
 * offline evaluation (npm run ml:eval, ml/eval/val/episodes-mlp.csv) exactly on every val episode,
 * so what a visitor sees in the browser is the evaluated policy, not a variant of it.
 */

function rows(csv: string): Record<string, string>[] {
  const [header, ...body] = parseCsv(csv)
  return body.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i]])))
}

const policy = createModelPolicy('mlp', loadPolicyModel(JSON.parse(modelJson)))
const episodes = rows(valEpisodesCsv)
const evaluated = new Map(rows(mlpEpisodesCsv).map((r) => [r.map_seed, r]))

describe('browser planning reproduces the offline evaluation (val split)', () => {
  it('MLP rollouts and A* routes match ml:eval on all val episodes', () => {
    const mismatches: string[] = []
    let compared = 0
    for (const episode of episodes) {
      if (episode.generation_status !== 'ok') continue
      const generated = generateMap({
        size: Number(episode.grid_size),
        cellSizeM: ML_CELL_SIZE_M,
        density: Number(episode.obstacle_density),
        seed: Number(episode.map_seed),
      })
      if (generated.status !== 'ok') {
        mismatches.push(`${episode.map_seed}: map generation failed`)
        continue
      }
      const { map, start, goal } = generated
      if (mapId(snapshotMap(map)) !== episode.map_id) mismatches.push(`${episode.map_seed}: map_id differs`)
      const expected = evaluated.get(episode.map_seed)
      if (!expected) {
        mismatches.push(`${episode.map_seed}: missing from episodes-mlp.csv`)
        continue
      }

      const astar = planRoute(map, start, goal)
      const reachable = episode.reachable === 'true'
      if (astar.reachable !== reachable) mismatches.push(`${episode.map_seed}: A* reachability differs`)
      if (reachable && Math.abs(pathCost(astar.path) - Number(episode.optimal_cost)) > 1e-9) {
        mismatches.push(`${episode.map_seed}: A* cost differs`)
      }

      const plan = planWithPolicy(map, start, goal, policy)
      const outcome = plan.outcome === 'arrived' ? 'arrived' : plan.outcome
      if (outcome !== expected.end_reason) mismatches.push(`${episode.map_seed}: outcome ${outcome} vs ${expected.end_reason}`)
      if (plan.moves !== Number(expected.steps)) mismatches.push(`${episode.map_seed}: moves ${plan.moves} vs ${expected.steps}`)
      if (Math.abs(pathCost(plan.path) - Number(expected.path_cost)) > 1e-9) mismatches.push(`${episode.map_seed}: path cost differs`)
      compared++
    }
    expect(mismatches).toEqual([])
    expect(compared).toBe(504)
  })
})
