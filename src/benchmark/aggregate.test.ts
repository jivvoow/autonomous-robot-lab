import { describe, expect, it } from 'vitest'
import pyRatioCsv from '../../analysis/results/astar_vs_dijkstra_summary.csv?raw'
import pyDrivesCsv from '../../analysis/results/drives_summary.csv?raw'
import pyReachabilityCsv from '../../analysis/results/reachability.csv?raw'
import pySummaryJson from '../../analysis/results/summary.json?raw'
import pyWeightedCsv from '../../analysis/results/weighted_astar_tradeoff.csv?raw'
import drivesCsv from '../../data/benchmarks/bench-full-s20261124/drives.csv?raw'
import experimentJson from '../../data/benchmarks/bench-full-s20261124/experiment.json?raw'
import mapsCsv from '../../data/benchmarks/bench-full-s20261124/maps.csv?raw'
import planningCsv from '../../data/benchmarks/bench-full-s20261124/planning.csv?raw'
import { BOOTSTRAP_RESAMPLES, BOOTSTRAP_SEED, CI_LEVEL, GAP_TOLERANCE, medianWithCi, summarize, wilsonInterval } from './aggregate'
import type { AnalyticsFilter, ExperimentData, MedianWithCi } from './analytics'
import { parseExperimentFiles } from './datasetLoader'
import { parseCsv } from './export'
import { createRng, randomInt } from './prng'
import { runBenchmark } from './runner'
import type { BenchmarkConfig, ExperimentRecord } from './schema'
import { quantile } from './stats'

const NO_FILTER: AnalyticsFilter = { gridSizes: [], densities: [], algorithmKeys: [] }

/** Python result CSVs are written with 10 significant digits. */
const CSV_REL_TOL = 1e-9

function closeRel(actual: number | null, expected: number, tol = CSV_REL_TOL): void {
  expect(actual).not.toBeNull()
  const scale = Math.max(Math.abs(expected), 1e-300)
  expect(Math.abs((actual as number) - expected) / scale, `${actual} vs ${expected}`).toBeLessThanOrEqual(tol)
}

/** summary.json rounds every float to 6 significant digits (`r6` in the script). */
function sameAs6g(actual: number | null, expected: number): void {
  expect(actual).not.toBeNull()
  expect(Number((actual as number).toPrecision(6)), `${actual} vs ${expected}`).toBe(expected)
}

function readTable(text: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(text)
  return rows.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i]])))
}

function ciContainsMedian(m: MedianWithCi): void {
  expect(m.median).not.toBeNull()
  expect(m.ciLow as number).toBeLessThanOrEqual(m.median as number)
  expect(m.ciHigh as number).toBeGreaterThanOrEqual(m.median as number)
}

const committed: ExperimentData = parseExperimentFiles({ experimentJson, mapsCsv, planningCsv, drivesCsv }, 'committed')

describe('summarize — cross-check against the Python analysis (analysis/results)', () => {
  const summary = summarize(committed, NO_FILTER)
  const py = JSON.parse(pySummaryJson) as {
    reachability: { by_density_all_sizes: Record<string, { rate: number; n: number; wilson: [number, number] }> }
    astar_vs_dijkstra_reachable: {
      n_maps: number
      expanded_ratio_median: number
      time_ratio_median: number
      by_size: Record<string, { n: number; expanded_median: number; time_median: number }>
      by_density: Record<string, { n: number; expanded_median: number; time_median: number }>
    }
    weighted_astar_pooled: Record<string, { n: number; share_gap_positive: number; gap_max: number; gap_mean: number }>
    drives: { n_arrived: number; size_all: { n_arrived: number; distance_ratio_median: number } }
  }

  it('counts', () => {
    expect(summary.counts).toEqual({
      maps: 600,
      mapsFailed: 0,
      reachableMaps: 512,
      planningRows: 3000,
      planningErrors: 0,
      drives: 600,
      drivesArrived: py.drives.n_arrived,
    })
    expect(summary.available).toEqual({
      gridSizes: [20, 50, 100],
      densities: [0.05, 0.1, 0.2, 0.3, 0.4],
      algorithmKeys: ['astar', 'dijkstra', 'weighted-astar-w1.5', 'weighted-astar-w2', 'weighted-astar-w3'],
    })
  })

  it('reachability per (size, density) and pooled per density', () => {
    const table = readTable(pyReachabilityCsv)
    for (const row of table.filter((r) => r.grid_size !== 'all')) {
      const cell = summary.reachability.find((c) => c.gridSize === Number(row.grid_size) && c.density === Number(row.obstacle_density))
      expect(cell).toBeDefined()
      expect(cell?.total).toBe(Number(row.n_maps))
      expect(cell?.reachable).toBe(Number(row.n_reachable))
      closeRel(cell?.rate ?? null, Number(row.reachable_rate))
      closeRel(cell?.wilsonLow ?? null, Number(row.wilson_low))
      closeRel(cell?.wilsonHigh ?? null, Number(row.wilson_high))
    }
    expect(summary.reachability).toHaveLength(15)
    for (const [density, expected] of Object.entries(py.reachability.by_density_all_sizes)) {
      const cells = summary.reachability.filter((c) => c.density === Number(density))
      const k = cells.reduce((s, c) => s + c.reachable, 0)
      const n = cells.reduce((s, c) => s + c.total, 0)
      const { low, high } = wilsonInterval(k, n)
      expect(n).toBe(expected.n)
      sameAs6g(k / n, expected.rate)
      sameAs6g(low, expected.wilson[0])
      sameAs6g(high, expected.wilson[1])
      const pooledRow = table.find((r) => r.grid_size === 'all' && Number(r.obstacle_density) === Number(density))
      closeRel(k / n, Number(pooledRow?.reachable_rate))
      closeRel(low, Number(pooledRow?.wilson_low))
      closeRel(high, Number(pooledRow?.wilson_high))
    }
  })

  it('A* / Dijkstra paired ratio medians: pooled, by size and by (size, density)', () => {
    const astar = summary.ratios.filter((c) => c.algorithmKey === 'astar')
    const pooled = astar.find((c) => c.gridSize === null && c.density === null)
    const a = py.astar_vs_dijkstra_reachable
    expect(pooled?.nodesExpanded.n).toBe(a.n_maps)
    expect(pooled?.planningTimeMs.n).toBe(a.n_maps)
    sameAs6g(pooled?.nodesExpanded.median ?? null, a.expanded_ratio_median)
    sameAs6g(pooled?.planningTimeMs.median ?? null, a.time_ratio_median)
    for (const [size, expected] of Object.entries(a.by_size)) {
      const cell = astar.find((c) => c.gridSize === Number(size) && c.density === null)
      expect(cell?.nodesExpanded.n).toBe(expected.n)
      sameAs6g(cell?.nodesExpanded.median ?? null, expected.expanded_median)
      sameAs6g(cell?.planningTimeMs.median ?? null, expected.time_median)
    }

    const table = readTable(pyRatioCsv).filter((r) => r.obstacle_density === 'all' || r.grid_size !== 'all')
    let compared = 0
    for (const row of table) {
      const gridSize = row.grid_size === 'all' ? null : Number(row.grid_size)
      const density = row.obstacle_density === 'all' ? null : Number(row.obstacle_density)
      const cell = astar.find((c) => c.gridSize === gridSize && c.density === density)
      expect(cell, `cell ${row.grid_size}/${row.obstacle_density}`).toBeDefined()
      expect(cell?.nodesExpanded.n).toBe(Number(row.n_maps))
      closeRel(cell?.nodesExpanded.median ?? null, Number(row.expanded_median))
      closeRel(cell?.planningTimeMs.median ?? null, Number(row.time_median))
      compared++
    }
    expect(compared).toBe(1 + 3 + 15)
  })

  it('every ratio CI with n ≥ 2 contains its median', () => {
    for (const cell of summary.ratios) {
      for (const m of [cell.nodesExpanded, cell.planningTimeMs]) {
        if (m.n >= 2) ciContainsMedian(m)
      }
    }
    // 4 non-Dijkstra algorithms × (15 cells + 3 sizes + 5 densities pooled over sizes + pooled).
    expect(summary.ratios).toHaveLength(4 * 24)
  })

  it('A* / Dijkstra ratio medians per density with all sizes pooled', () => {
    for (const [density, expected] of Object.entries(py.astar_vs_dijkstra_reachable.by_density)) {
      const cell = summary.ratios.find((c) => c.algorithmKey === 'astar' && c.gridSize === null && c.density === Number(density))
      expect(cell?.nodesExpanded.n).toBe(expected.n)
      sameAs6g(cell?.nodesExpanded.median ?? null, expected.expanded_median)
      sameAs6g(cell?.planningTimeMs.median ?? null, expected.time_median)
    }
  })

  it('weighted A* quality: share suboptimal, mean and max gap (pooled and by size)', () => {
    const table = readTable(pyWeightedCsv)
    for (const [key, expected] of Object.entries(py.weighted_astar_pooled)) {
      const pooled = summary.quality.find((c) => c.algorithmKey === key && c.gridSize === null)
      expect(pooled?.n).toBe(expected.n)
      sameAs6g(pooled?.shareSuboptimal ?? null, expected.share_gap_positive)
      sameAs6g(pooled?.maxGap ?? null, expected.gap_max)
      sameAs6g(pooled?.meanGap ?? null, expected.gap_mean)
      for (const row of table.filter((r) => r.algorithm_key === key && r.obstacle_density === 'all')) {
        const gridSize = row.grid_size === 'all' ? null : Number(row.grid_size)
        const cell = summary.quality.find((c) => c.algorithmKey === key && c.gridSize === gridSize)
        expect(cell?.n).toBe(Number(row.n_maps))
        closeRel(cell?.shareSuboptimal ?? null, Number(row.share_gap_positive))
        closeRel(cell?.meanGap ?? null, Number(row.gap_mean))
        closeRel(cell?.maxGap ?? null, Number(row.gap_max))
      }
    }
  })

  it('A* and Dijkstra are optimal on every reachable map (gaps are at most float noise)', () => {
    for (const key of ['astar', 'dijkstra']) {
      for (const cell of summary.quality.filter((c) => c.algorithmKey === key)) {
        expect(cell.shareSuboptimal).toBe(0)
        expect(cell.maxGap as number).toBeLessThanOrEqual(GAP_TOLERANCE)
      }
    }
  })

  it('drive distance ratio median on arrived drives', () => {
    const all = readTable(pyDrivesCsv).find((r) => r.grid_size === 'all')
    expect(summary.driveDistanceRatio.n).toBe(py.drives.size_all.n_arrived)
    sameAs6g(summary.driveDistanceRatio.median, py.drives.size_all.distance_ratio_median)
    closeRel(summary.driveDistanceRatio.median, Number(all?.distance_ratio_median))
    ciContainsMedian(summary.driveDistanceRatio)
    for (const size of [20, 50, 100]) {
      const row = readTable(pyDrivesCsv).find((r) => r.grid_size === String(size))
      const bySize = summarize(committed, { gridSizes: [size], densities: [], algorithmKeys: [] })
      expect(bySize.driveDistanceRatio.n).toBe(Number(row?.n_arrived))
      closeRel(bySize.driveDistanceRatio.median, Number(row?.distance_ratio_median))
    }
  })
})

describe('summarize — filters and edge cases', () => {
  it('filters by size, density and algorithm', () => {
    const s = summarize(committed, { gridSizes: [20, 100], densities: [0.4], algorithmKeys: ['weighted-astar-w2'] })
    expect(s.counts.maps).toBe(80)
    expect(s.counts.planningRows).toBe(80)
    expect(s.counts.drives).toBe(80)
    expect(s.reachability.map((c) => [c.gridSize, c.density])).toEqual([
      [20, 0.4],
      [100, 0.4],
    ])
    expect(new Set(s.ratios.map((c) => c.algorithmKey))).toEqual(new Set(['weighted-astar-w2']))
    // (20, 0.4), (100, 0.4), size 20, size 100, density 0.4 over both sizes, pooled.
    expect(s.ratios).toHaveLength(6)
    expect(s.quality.map((c) => c.gridSize)).toEqual([20, 100, null])
    // Available values describe the whole dataset, not the filtered part.
    expect(s.available.gridSizes).toEqual([20, 50, 100])
    // Pooled cell equals the union of the size cells.
    const pooled = s.ratios.find((c) => c.gridSize === null)
    const bySize = s.ratios.filter((c) => c.gridSize !== null && c.density === null)
    expect(pooled?.nodesExpanded.n).toBe(bySize.reduce((n, c) => n + c.nodesExpanded.n, 0))
    expect(pooled?.nodesExpanded.n).toBe(s.counts.reachableMaps)
  })

  it('keeps Dijkstra as the baseline when it is not selected, and omits Dijkstra / Dijkstra', () => {
    const onlyDijkstra = summarize(committed, { gridSizes: [], densities: [], algorithmKeys: ['dijkstra'] })
    expect(onlyDijkstra.ratios).toEqual([])
    const onlyAstar = summarize(committed, { gridSizes: [], densities: [], algorithmKeys: ['astar'] })
    expect(onlyAstar.ratios.find((c) => c.gridSize === null && c.density === null)?.nodesExpanded.n).toBe(512)
  })

  it('a filter that matches nothing gives empty cells, not errors', () => {
    const s = summarize(committed, { gridSizes: [7], densities: [], algorithmKeys: [] })
    expect(s.counts).toEqual({ maps: 0, mapsFailed: 0, reachableMaps: 0, planningRows: 0, planningErrors: 0, drives: 0, drivesArrived: 0 })
    expect(s.reachability).toEqual([])
    // One pooled cell per algorithm remains, with n = 0 and nulls.
    for (const cell of s.ratios) expect(cell.nodesExpanded).toEqual({ n: 0, median: null, ciLow: null, ciHigh: null })
    for (const cell of s.quality) expect(cell).toMatchObject({ n: 0, shareSuboptimal: null, meanGap: null, maxGap: null })
    expect(s.driveDistanceRatio).toEqual({ n: 0, median: null, ciLow: null, ciHigh: null })
  })

  it('is deterministic, and memoised results equal fresh ones', () => {
    // Shallow copies are new cache keys, so both of these are computed from scratch.
    const a = summarize({ ...committed }, NO_FILTER)
    const b = summarize({ ...committed }, NO_FILTER)
    expect(a).toEqual(b)
    expect(summarize(committed, NO_FILTER)).toEqual(a)
    const filtered: AnalyticsFilter = { gridSizes: [20, 50], densities: [0.3, 0.4], algorithmKeys: [] }
    expect(summarize(committed, filtered)).toEqual(summarize({ ...committed }, filtered))
  }, 60_000)

  it('handles failed maps, error rows and missing timings in browser-style data', () => {
    const config: BenchmarkConfig = {
      experiment_id: 'agg-edge',
      base_seed: 11,
      grid_sizes: [8],
      cell_size_m: 0.5,
      obstacle_densities: [0.1, 1],
      maps_per_condition: 3,
      algorithms: [{ algorithm: 'astar' }, { algorithm: 'dijkstra' }, { algorithm: 'weighted-astar', weight: 0.5 }],
      warmup_searches: 0,
      timing_repeats: 0,
      min_batch_ms: 1,
      max_batch_iterations: 5,
      run_drives: true,
    }
    const result = runBenchmark(config, { now: () => 0 })
    const experiment = { config, counts: {} } as unknown as ExperimentRecord
    const data: ExperimentData = {
      source: 'browser',
      experiment,
      maps: result.maps,
      planning: result.planning,
      timings: result.timings,
      drives: result.drives,
    }
    const s = summarize(data, NO_FILTER)
    expect(s.counts.mapsFailed).toBe(3)
    expect(s.counts.planningErrors).toBe(3)
    // Failed maps are not in the reachability denominator.
    const full = s.reachability.find((c) => c.density === 1)
    expect(full).toMatchObject({ total: 0, rate: null, wilsonLow: null, wilsonHigh: null })
    const astar = s.ratios.find((c) => c.algorithmKey === 'astar' && c.gridSize === null)
    // Untimed rows: time ratio has no data while the node ratio does.
    expect(astar?.planningTimeMs.n).toBe(0)
    expect(astar?.nodesExpanded.n).toBe(s.counts.reachableMaps)
    // Error rows (w < 1 rejected) never enter a ratio or quality cell.
    const rejected = s.ratios.find((c) => c.algorithmKey === 'weighted-astar-w0.5' && c.gridSize === null)
    expect(rejected?.nodesExpanded.n).toBe(0)
    expect(s.quality.find((c) => c.algorithmKey === 'weighted-astar-w0.5' && c.gridSize === null)?.n).toBe(0)
  })
})

describe('wilsonInterval', () => {
  it('matches known values and stays in [0, 1]', () => {
    expect(wilsonInterval(0, 0)).toEqual({ low: null, high: null })
    const all = wilsonInterval(40, 40)
    expect(all.high).toBe(1)
    expect(all.low).toBeCloseTo(0.9123783988, 9)
    const none = wilsonInterval(0, 10)
    expect(none.low).toBe(0)
    const half = wilsonInterval(5, 10)
    expect((half.low as number) + (half.high as number)).toBeCloseTo(1, 12)
  })
})

describe('medianWithCi', () => {
  /** Straightforward bootstrap with the same random stream: draw indices, sort, take the median. */
  function reference(values: number[], resamples: number): { low: number; high: number } {
    const sorted = [...values].sort((a, b) => a - b)
    const rng = createRng(BOOTSTRAP_SEED)
    const stats: number[] = []
    for (let b = 0; b < resamples; b++) {
      const counts = new Array<number>(values.length).fill(0)
      for (let i = 0; i < values.length; i++) counts[randomInt(rng, values.length)]++
      const sample: number[] = []
      counts.forEach((c, i) => {
        for (let k = 0; k < c; k++) sample.push(sorted[i])
      })
      const h = (sample.length - 1) / 2
      const lo = Math.floor(h)
      stats.push(sample[lo] + (h - lo) * (sample[Math.min(lo + 1, sample.length - 1)] - sample[lo]))
    }
    const alpha = (1 - CI_LEVEL) / 2
    return { low: quantile(stats, alpha), high: quantile(stats, 1 - alpha) }
  }

  it.each([
    ['odd n', [5, 1, 4, 2, 3, 9, 7]],
    ['even n', [0.3, 0.1, 0.4, 0.15, 0.9, 0.26]],
    ['ties', [1, 1, 1, 2, 2, 3, 3, 3, 3, 10]],
    ['n = 2', [1, 2]],
  ])('matches a naive sort-based bootstrap (%s)', (_name, values) => {
    const result = medianWithCi(values, 300)
    const expected = reference(values, 300)
    expect(result.ciLow).toBe(expected.low)
    expect(result.ciHigh).toBe(expected.high)
  })

  it('n = 0 and n = 1', () => {
    expect(medianWithCi([])).toEqual({ n: 0, median: null, ciLow: null, ciHigh: null })
    expect(medianWithCi([4.2])).toEqual({ n: 1, median: 4.2, ciLow: null, ciHigh: null })
  })

  it('constant input gives a zero-width CI; result does not depend on input order', () => {
    expect(medianWithCi([2, 2, 2, 2])).toEqual({ n: 4, median: 2, ciLow: 2, ciHigh: 2 })
    const values = Array.from({ length: 101 }, (_, i) => Math.sin(i) * 10)
    expect(medianWithCi([...values].reverse())).toEqual(medianWithCi(values))
    const r = medianWithCi(values)
    ciContainsMedian(r)
    expect(r.ciLow as number).toBeGreaterThanOrEqual(Math.min(...values))
  })

  it('throws on non-finite input instead of returning NaN', () => {
    expect(() => medianWithCi([1, Number.NaN])).toThrow(RangeError)
  })

  it('uses the documented resample count', () => {
    expect(BOOTSTRAP_RESAMPLES).toBeGreaterThanOrEqual(2000)
  })
})
