import { describe, expect, it } from 'vitest'
import { runBenchmark } from './runner'
import type { BenchmarkConfig, PlanningRecord } from './schema'
import { validateBenchmark, type BenchmarkData } from './validate'

const CONFIG: BenchmarkConfig = {
  experiment_id: 'v',
  base_seed: 11,
  grid_sizes: [10],
  cell_size_m: 0.5,
  obstacle_densities: [0.15, 0.4],
  maps_per_condition: 3,
  algorithms: [{ algorithm: 'astar' }, { algorithm: 'dijkstra' }, { algorithm: 'weighted-astar', weight: 3 }],
  warmup_searches: 0,
  timing_repeats: 2,
  min_batch_ms: 2,
  max_batch_iterations: 50,
  run_drives: true,
}

let tick = 0
const data = runBenchmark(CONFIG, { now: () => tick++ })

function withPlanning(index: number, patch: Partial<PlanningRecord>): BenchmarkData {
  const planning = data.planning.map((row, i) => (i === index ? { ...row, ...patch } : row))
  return { ...data, planning }
}

const firstFound = data.planning.findIndex((r) => r.path_found && r.algorithm === 'astar')

describe('validateBenchmark', () => {
  it('accepts a real result', () => {
    expect(validateBenchmark(CONFIG, data)).toEqual([])
  })

  it('detects a suboptimal admissible search and a negative gap', () => {
    expect(validateBenchmark(CONFIG, withPlanning(firstFound, { optimality_gap: 0.1 })).map((i) => i.message).join()).toMatch(/not optimal/)
    expect(validateBenchmark(CONFIG, withPlanning(firstFound, { optimality_gap: -0.1 })).map((i) => i.message).join()).toMatch(/negative/)
  })

  it('detects path_found disagreeing with reachability and a missing error_message', () => {
    const noPath = { termination_reason: 'no_path' as const, path_found: false, path_cost: null, path_cells: null, path_length_m: null, optimality_gap: null }
    expect(validateBenchmark(CONFIG, withPlanning(firstFound, noPath)).map((i) => i.message).join()).toMatch(/reachable/)
    expect(validateBenchmark(CONFIG, withPlanning(firstFound, { termination_reason: 'error' })).map((i) => i.message).join()).toMatch(/error_message/)
  })

  it('detects missing rows, lost timing samples and mismatched drives', () => {
    expect(validateBenchmark(CONFIG, { ...data, planning: data.planning.slice(1) }).length).toBeGreaterThan(0)
    expect(validateBenchmark(CONFIG, { ...data, timings: data.timings.slice(0, -1) }).map((i) => i.message).join()).toMatch(/timing samples, expected/)
    const drives = data.drives.map((d, i) => (i === 0 ? { ...d, arrival_success: !d.arrival_success } : d))
    expect(validateBenchmark(CONFIG, { ...data, drives }).map((i) => i.message).join()).toMatch(/arrival_success/)
  })

  it('joins rows to maps by random_seed, not by output order', () => {
    const reversed = { ...data, planning: [...data.planning].reverse(), timings: [...data.timings].reverse() }
    expect(validateBenchmark(CONFIG, reversed)).toEqual([])
  })

  it('accepts maps that share a layout (same map_id) but differ in start/goal', () => {
    const config: BenchmarkConfig = { ...CONFIG, obstacle_densities: [0], maps_per_condition: 4 }
    let t = 0
    const result = runBenchmark(config, { now: () => t++ })
    expect(new Set(result.maps.map((m) => m.map_id)).size).toBe(1)
    expect(new Set(result.maps.map((m) => m.random_seed)).size).toBe(4)
    expect(validateBenchmark(config, result)).toEqual([])
    // Swapping the seeds of two maps' rows is detected even though map_id still matches.
    const [a, b] = [result.maps[0].random_seed, result.maps[1].random_seed]
    const swapped = result.planning.map((r) => (r.random_seed === a ? { ...r, random_seed: b } : r))
    expect(validateBenchmark(config, { ...result, planning: swapped }).length).toBeGreaterThan(0)
  })

  it('detects rows for an unknown map and a non-error row without a weight', () => {
    expect(validateBenchmark(CONFIG, withPlanning(firstFound, { random_seed: 12345 })).map((i) => i.message).join()).toMatch(/missing or failed/)
    expect(validateBenchmark(CONFIG, withPlanning(firstFound, { heuristic_weight: null })).map((i) => i.message).join()).toMatch(/heuristic_weight/)
    const timings = data.timings.map((s, i) => (i === 0 ? { ...s, random_seed: 12345 } : s))
    expect(validateBenchmark(CONFIG, { ...data, timings }).map((i) => i.message).join()).toMatch(/missing or failed/)
  })

  it('detects a timing summary out of order', () => {
    const issues = validateBenchmark(CONFIG, withPlanning(firstFound, { planning_time_ms_min: 99 }))
    expect(issues.map((i) => i.message)).toContain('timing summary out of order')
  })
})
