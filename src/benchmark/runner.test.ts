import { describe, expect, it } from 'vitest'
import { buildDataset } from '../telemetry/export'
import { validateDataset } from '../telemetry/validate'
import { algorithmKey, calibrateBatchSize, runBenchmark, type BenchmarkProgress } from './runner'
import type { BenchmarkConfig, PlanningRecord } from './schema'
import { validateBenchmark } from './validate'

/** Deterministic fake clock: every call advances by 1 ms. */
function counterClock() {
  let t = 0
  return () => t++
}

const CONFIG: BenchmarkConfig = {
  experiment_id: 'test-exp',
  base_seed: 99,
  grid_sizes: [8, 12],
  cell_size_m: 0.5,
  obstacle_densities: [0.1, 0.35],
  maps_per_condition: 3,
  algorithms: [{ algorithm: 'astar' }, { algorithm: 'dijkstra' }, { algorithm: 'weighted-astar', weight: 2 }],
  warmup_searches: 2,
  timing_repeats: 3,
  min_batch_ms: 4,
  max_batch_iterations: 100,
  run_drives: true,
}

const TIME_FIELDS = [
  'timing_iterations',
  'planning_time_ms_median',
  'planning_time_ms_mean',
  'planning_time_ms_min',
  'planning_time_ms_p90',
] as const

function withoutTimes(rows: readonly PlanningRecord[]) {
  return rows.map((row) => {
    const copy: Record<string, unknown> = { ...row }
    for (const field of TIME_FIELDS) delete copy[field]
    return copy
  })
}

describe('algorithmKey', () => {
  it('labels each configuration', () => {
    expect(algorithmKey({ algorithm: 'astar' })).toBe('astar')
    expect(algorithmKey({ algorithm: 'dijkstra' })).toBe('dijkstra')
    expect(algorithmKey({ algorithm: 'weighted-astar', weight: 1.5 })).toBe('weighted-astar-w1.5')
    expect(algorithmKey({ algorithm: 'weighted-astar', weight: 2 })).toBe('weighted-astar-w2')
  })
})

describe('runBenchmark', () => {
  const result = runBenchmark(CONFIG, { now: counterClock() })
  const designMaps = 2 * 2 * 3

  it('produces one map record per design cell and maps × algorithms planning rows', () => {
    expect(result.maps).toHaveLength(designMaps)
    const ok = result.maps.filter((m) => m.generation_status === 'ok')
    expect(ok).toHaveLength(designMaps)
    expect(result.planning).toHaveLength(designMaps * 3)
    expect(result.timings).toHaveLength(designMaps * 3 * CONFIG.timing_repeats)
    expect(result.drives).toHaveLength(designMaps)
    expect(result.layouts).toHaveLength(designMaps)
    expect(new Set(result.maps.map((m) => m.random_seed)).size).toBe(designMaps)
  })

  it('tags planning rows and timing samples with the seed of their map', () => {
    result.maps.forEach((m, i) => {
      for (const row of result.planning.slice(i * 3, i * 3 + 3)) {
        expect(row.random_seed).toBe(m.random_seed)
        expect(row.map_id).toBe(m.map_id)
      }
      for (const sample of result.timings.slice(i * 9, i * 9 + 9)) {
        expect(sample.random_seed).toBe(m.random_seed)
        expect(sample.map_id).toBe(m.map_id)
      }
    })
  })

  it('passes every benchmark invariant', () => {
    expect(validateBenchmark(CONFIG, result)).toEqual([])
  })

  it('includes both reachable and unreachable maps (no reachability filtering)', () => {
    const reachable = result.maps.map((m) => m.reachable)
    expect(reachable).toContain(true)
    expect(reachable).toContain(false)
  })

  it('A* and Dijkstra match the reference cost; Weighted A* is never better', () => {
    for (const row of result.planning) {
      if (!row.path_found) {
        expect(row.optimality_gap).toBeNull()
        expect(row.termination_reason).toBe('no_path')
        continue
      }
      expect(row.optimality_gap).not.toBeNull()
      if (row.algorithm === 'weighted-astar') {
        expect(row.heuristic_weight).toBe(2)
        expect(row.optimality_gap as number).toBeGreaterThanOrEqual(-1e-12)
        expect(row.optimality_gap as number).toBeLessThanOrEqual(1 + 1e-9)
      } else {
        expect(Math.abs(row.optimality_gap as number)).toBeLessThan(1e-12)
      }
      expect(row.path_length_m).toBeCloseTo((row.path_cost as number) * 0.5, 12)
    }
  })

  it('records timing from the injected clock only', () => {
    // Counter clock: every batch spans exactly 1 tick (1 ms) whatever its size, so it never reaches
    // min_batch_ms = 4 and calibration stops at the cap (100); each search then reads 1 / 100 ms.
    for (const sample of result.timings) {
      expect(sample.iterations).toBe(100)
      expect(sample.time_ms_per_search).toBe(0.01)
    }
    for (const row of result.planning) {
      expect(row.timing_iterations).toBe(100)
      expect(row.timing_repeats).toBe(3)
      expect(row.planning_time_ms_median).toBe(0.01)
      expect(row.planning_time_ms_p90).toBe(0.01)
    }
  })

  it('drives are deterministic auto runs that arrive exactly on reachable maps', () => {
    result.maps.forEach((m, i) => {
      const drive = result.drives[i]
      expect(drive.source).toBe('auto')
      expect(drive.experiment_id).toBe('test-exp')
      expect(drive.map_id).toBe(m.map_id)
      expect(drive.arrival_success).toBe(m.reachable)
      expect(drive.end_reason).toBe(m.reachable ? 'arrived' : 'no_path')
    })
    expect(new Set(result.drives.map((d) => d.run_id)).size).toBe(result.drives.length)
  })

  it('passes full drive snapshots (with samples) to onDrive and they validate', () => {
    let validated = 0
    runBenchmark(
      { ...CONFIG, grid_sizes: [8], timing_repeats: 0 },
      {
        now: counterClock(),
        onDrive: (snapshot) => {
          expect(snapshot.samples.length).toBeGreaterThan(0)
          const env = { app_version: 'test', git_commit: null, node_version: null, os: null, user_agent: null }
          expect(validateDataset(buildDataset(snapshot, env, 'x'))).toEqual([])
          validated++
        },
      },
    )
    expect(validated).toBe(6)
  })

  it('is deterministic apart from timing values', () => {
    let wobble = 0
    // A different clock (uneven ticks) must change nothing but the timing fields.
    const other = runBenchmark(CONFIG, { now: () => (wobble += 0.37 + (wobble % 3)) })
    expect(other.maps).toEqual(result.maps)
    expect(withoutTimes(other.planning)).toEqual(withoutTimes(result.planning))
    expect(other.drives).toEqual(result.drives)
    expect(other.layouts).toEqual(result.layouts)
    expect(other.timings.map(({ time_ms_per_search: _t, iterations: _i, ...rest }) => rest)).toEqual(
      result.timings.map(({ time_ms_per_search: _t, iterations: _i, ...rest }) => rest),
    )
    // Same clock → identical everything.
    expect(runBenchmark(CONFIG, { now: counterClock() })).toEqual(result)
  })

  it('a different base seed gives different maps', () => {
    const other = runBenchmark({ ...CONFIG, base_seed: 100, timing_repeats: 0, run_drives: false }, { now: counterClock() })
    expect(other.maps.map((m) => m.map_id)).not.toEqual(result.maps.map((m) => m.map_id))
  })

  it('times algorithms in a seeded-shuffled order per map, but reports rows in config order', () => {
    const orders = new Set<string>()
    for (let i = 0; i < designMaps; i++) {
      const perMap = result.timings.slice(i * 9, (i + 1) * 9)
      orders.add([0, 3, 6].map((k) => perMap[k].algorithm_key).join('|'))
      expect(result.planning.slice(i * 3, i * 3 + 3).map((r) => r.algorithm_key)).toEqual(['astar', 'dijkstra', 'weighted-astar-w2'])
    }
    expect(orders.size).toBeGreaterThan(1)
  })

  it('reports warmup and map progress', () => {
    const events: BenchmarkProgress[] = []
    runBenchmark({ ...CONFIG, timing_repeats: 0, run_drives: false }, { now: counterClock(), onProgress: (p) => events.push({ ...p }) })
    expect(events[0]).toEqual({ phase: 'warmup', done: 0, total: 6 })
    expect(events.filter((e) => e.phase === 'warmup').at(-1)).toEqual({ phase: 'warmup', done: 6, total: 6 })
    expect(events.at(-1)).toEqual({ phase: 'maps', done: designMaps, total: designMaps })
  })
})

describe('runBenchmark edge cases', () => {
  it('records failed maps with nulls and a reason, and skips planning for them', () => {
    const config: BenchmarkConfig = { ...CONFIG, grid_sizes: [1, 6], obstacle_densities: [0.2, 1], maps_per_condition: 2, timing_repeats: 1 }
    const result = runBenchmark(config, { now: counterClock() })
    expect(result.maps).toHaveLength(8)
    const failed = result.maps.filter((m) => m.generation_status === 'failed')
    // size 1: both densities fail; size 6: density 1 fails.
    expect(failed).toHaveLength(6)
    for (const m of failed) {
      expect(m.map_id).toBe('')
      expect(m.obstacle_count).toBeNull()
      expect(m.actual_density).toBeNull()
      expect(m.reachable).toBeNull()
      expect(m.start_col).toBeNull()
      expect(m.start_goal_octile).toBeNull()
      expect(m.failure_reason).toMatch(/free cell|density/)
    }
    expect(result.planning).toHaveLength(2 * 3)
    expect(result.drives).toHaveLength(2)
    expect(validateBenchmark(config, result)).toEqual([])
  })

  it('turns a throwing search into error rows and continues with the other algorithms', () => {
    const config: BenchmarkConfig = {
      ...CONFIG,
      grid_sizes: [8],
      obstacle_densities: [0.1],
      maps_per_condition: 2,
      algorithms: [{ algorithm: 'weighted-astar', weight: 0.5 }, { algorithm: 'astar' }],
    }
    const result = runBenchmark(config, { now: counterClock() })
    expect(result.planning).toHaveLength(4)
    const errors = result.planning.filter((r) => r.termination_reason === 'error')
    expect(errors).toHaveLength(2)
    for (const row of errors) {
      expect(row.algorithm_key).toBe('weighted-astar-w0.5')
      // The configuration was rejected, so no weight was used.
      expect(row.heuristic_weight).toBeNull()
      expect(row.error_message).toMatch(/weight/)
      expect(row.path_found).toBe(false)
      expect(row.path_cost).toBeNull()
      expect(row.nodes_expanded).toBeNull()
      expect(row.timing_iterations).toBeNull()
      expect(row.timing_repeats).toBe(0)
      expect(row.planning_time_ms_median).toBeNull()
    }
    const astar = result.planning.filter((r) => r.algorithm === 'astar')
    expect(astar.every((r) => r.termination_reason !== 'error' && r.planning_time_ms_median !== null)).toBe(true)
    // Only A* was timed.
    expect(result.timings.every((t) => t.algorithm_key === 'astar')).toBe(true)
    expect(result.timings).toHaveLength(2 * config.timing_repeats)
    expect(validateBenchmark(config, result)).toEqual([])
  })

  it('without timing or drives, leaves timing fields null and drives empty', () => {
    const result = runBenchmark({ ...CONFIG, timing_repeats: 0, run_drives: false, warmup_searches: 0 }, { now: counterClock() })
    expect(result.timings).toEqual([])
    expect(result.drives).toEqual([])
    expect(result.planning.every((r) => r.timing_iterations === null && r.timing_repeats === 0)).toBe(true)
  })

  it('caps iterations at max_batch_iterations and keeps at least one', () => {
    const capped = runBenchmark({ ...CONFIG, grid_sizes: [8], min_batch_ms: 1000, max_batch_iterations: 7, run_drives: false }, { now: counterClock() })
    expect(capped.timings.every((t) => t.iterations === 7)).toBe(true)
    const floor = runBenchmark({ ...CONFIG, grid_sizes: [8], min_batch_ms: 0, run_drives: false }, { now: counterClock() })
    expect(floor.timings.every((t) => t.iterations === 1 && t.time_ms_per_search === 1)).toBe(true)
  })

  it('rejects malformed configs and a clock running backwards', () => {
    expect(() => runBenchmark({ ...CONFIG, experiment_id: '' }, { now: counterClock() })).toThrow(RangeError)
    expect(() => runBenchmark({ ...CONFIG, base_seed: -1 }, { now: counterClock() })).toThrow(RangeError)
    expect(() => runBenchmark({ ...CONFIG, grid_sizes: [2.5] }, { now: counterClock() })).toThrow(RangeError)
    expect(() => runBenchmark({ ...CONFIG, obstacle_densities: [Number.NaN] }, { now: counterClock() })).toThrow(RangeError)
    expect(() => runBenchmark({ ...CONFIG, algorithms: [] }, { now: counterClock() })).toThrow(RangeError)
    expect(() => runBenchmark({ ...CONFIG, algorithms: [{ algorithm: 'astar' }, { algorithm: 'astar' }] }, { now: counterClock() })).toThrow(/duplicate/)
    expect(() => runBenchmark({ ...CONFIG, algorithms: [{ algorithm: 'weighted-astar' }] }, { now: counterClock() })).toThrow(RangeError)
    let t = 1000
    expect(() => runBenchmark(CONFIG, { now: () => (t -= 1) })).toThrow(/clock/)
  })

  it('drive plan length matches the A* planning row (shared optimum)', () => {
    const result = runBenchmark({ ...CONFIG, timing_repeats: 0 }, { now: counterClock() })
    const astarRows = result.planning.filter((r) => r.algorithm === 'astar')
    astarRows.forEach((row, i) => {
      const drive = result.drives[i]
      if (row.path_length_m === null) expect(drive.planned_path_length_m).toBeNull()
      else expect(drive.planned_path_length_m).toBeCloseTo(row.path_length_m, 9)
    })
  })
})

describe('calibrateBatchSize', () => {
  /** Simulated work clock: each search costs `costMs`; `now` only resolves to `resolutionMs`. */
  function simulated(costMs: number, resolutionMs: number) {
    let t = 0
    return {
      now: () => Math.floor(t / resolutionMs) * resolutionMs,
      once: () => {
        t += costMs
      },
    }
  }

  it('finds a batch that reaches the target even when one search is below the clock resolution', () => {
    // 3 µs per search, 0.1 ms clock: one search always reads 0, but 1024 searches read ≈ 3.0 ms.
    const { now, once } = simulated(0.003, 0.1)
    expect(calibrateBatchSize(now, once, 2, 10_000)).toBe(1024)
  })

  it('returns 1 when a single search already exceeds the target', () => {
    const { now, once } = simulated(5, 0.1)
    expect(calibrateBatchSize(now, once, 2, 10_000)).toBe(1)
  })

  it('stops at the cap when the target is never reached', () => {
    const { now, once } = simulated(0, 0.1)
    expect(calibrateBatchSize(now, once, 2, 300)).toBe(300)
  })
})
