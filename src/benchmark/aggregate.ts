import type { DriveRun } from '../telemetry/schema'
import type {
  AnalyticsCounts,
  AnalyticsFilter,
  AnalyticsSummary,
  ExperimentData,
  MedianWithCi,
  QualityCell,
  RatioCell,
  ReachabilityCell,
} from './analytics'
import type { MapRecord, PlanningRecord } from './schema'
import { median } from './stats'

/*
 * Analytics summary of one experiment, computed from the typed rows only (nothing hard-coded).
 * Mirrors analysis/analyze_benchmark.py so the browser and the Python report agree on every
 * point estimate (checked against analysis/results in aggregate.test.ts):
 *
 * - Reachability: per (size, density), reachable ok maps / ok maps, 95% Wilson interval.
 *   Failed maps (nothing generated) are not in the denominator.
 * - Ratios: per map, algorithm / Dijkstra on the same map (planning rows joined by random_seed),
 *   only on reachable maps where both rows found a path; summarised as the median of the
 *   per-map ratios with a percentile-bootstrap 95% CI. A pair is skipped for one metric when
 *   either value is null (not measured, e.g. timing_repeats = 0 or an error row) or Dijkstra's
 *   value is 0 (ratio undefined). The Python script does not guard these cases because they
 *   never occur in the committed dataset (asserted there); skipping them here keeps a ratio
 *   from becoming Infinity/NaN in browser-generated data. Each MedianWithCi carries its own n.
 * - Quality: optimality_gap on reachable maps where the row found a path. Negative gaps are
 *   float noise (observed minimum ≈ −3e-16) and are clamped to 0 before any statistic, exactly
 *   like the script's `clip(lower=0)`; a map counts as suboptimal when the gap > 1e-9.
 * - Drives: total_distance_m / planned_path_length_m on arrived drives (planned length > 0).
 *   Drives carry no seed or density, so each is attributed to its map by
 *   (map_id, grid size, start, goal); a drive that matches no map is left out.
 *
 * Bootstrap: the script uses NumPy's generator with 5,000 resamples; here the project PRNG
 * (mulberry32, fixed seed, fresh stream per statistic so results don't depend on call order)
 * with BOOTSTRAP_RESAMPLES resamples. CIs therefore differ slightly from the report; medians don't.
 *
 * Filtering: grid sizes and densities restrict maps (and the rows attributed to them);
 * algorithm keys restrict planning rows, ratios and quality cells. Dijkstra stays the ratio
 * baseline even when it is not selected. Drives (always A*) are not affected by the algorithm
 * filter.
 */

export const BOOTSTRAP_SEED = 20261124
export const BOOTSTRAP_RESAMPLES = 2000
export const CI_LEVEL = 0.95
/** Optimality gaps at or below this are float noise, not a longer path. */
export const GAP_TOLERANCE = 1e-9
const BASELINE_KEY = 'dijkstra'
/** Two-sided 95% normal quantile, same constant as the Python script. */
const Z_95 = 1.959963984540054
const UINT32_RANGE = 0x1_0000_0000
/** mulberry32 step constant, as in prng.ts. */
const MULBERRY_INCREMENT = 0x6d2b79f5

/** 95% Wilson score interval for k successes out of n; nulls when n = 0. */
export function wilsonInterval(k: number, n: number): { low: number | null; high: number | null } {
  if (n === 0) return { low: null, high: null }
  const p = k / n
  const z2 = Z_95 * Z_95
  const denom = 1 + z2 / n
  const centre = (p + z2 / (2 * n)) / denom
  const half = (Z_95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) }
}

/**
 * Median with a seeded percentile-bootstrap CI (type-7 quantiles of the resampled medians).
 * A resample is drawn as multiplicities over the sorted values, so its median is found by a
 * linear scan instead of a sort.
 */
export function medianWithCi(values: readonly number[], resamples = BOOTSTRAP_RESAMPLES, seed = BOOTSTRAP_SEED): MedianWithCi {
  const n = values.length
  if (n === 0) return { n: 0, median: null, ciLow: null, ciHigh: null }
  const point = median(values)
  if (n < 2) return { n, median: point, ciLow: null, ciHigh: null }

  const sorted = Float64Array.from(values).sort()
  const counts = new Uint32Array(n)
  const stats = new Float64Array(resamples)
  // Same stream as createRng(seed) + randomInt(rng, n) from prng.ts (rejection sampling, no
  // modulo bias), inlined because this loop runs millions of times per summary; the equivalence
  // is checked in aggregate.test.ts.
  if (!Number.isInteger(seed) || seed < 0 || seed >= UINT32_RANGE) throw new RangeError(`seed must be a uint32, got ${seed}`)
  let state = seed | 0
  const limit = UINT32_RANGE - (UINT32_RANGE % n)
  const h = (n - 1) / 2
  const lo = Math.floor(h)
  const frac = h - lo
  for (let b = 0; b < resamples; b++) {
    counts.fill(0)
    for (let i = 0; i < n; i++) {
      let r: number
      do {
        state = (state + MULBERRY_INCREMENT) | 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        r = (t ^ (t >>> 14)) >>> 0
      } while (r >= limit)
      // = r % n without V8's slow double modulo (r ≥ 2^31 is not a small integer); the floor
      // division is exact because n ≪ 2^20.
      counts[r - Math.floor(r / n) * n]++
    }
    // Order statistics lo and lo + 1 of the resample.
    let seen = 0
    let j = 0
    while (seen + counts[j] <= lo) seen += counts[j++]
    const a = sorted[j]
    let value = a
    if (frac > 0) {
      const next = seen + counts[j] > lo + 1 ? a : nextPresent(sorted, counts, j)
      value = a + frac * (next - a)
    }
    stats[b] = value
  }
  stats.sort()
  const alpha = (1 - CI_LEVEL) / 2
  return { n, median: point, ciLow: sortedQuantile(stats, alpha), ciHigh: sortedQuantile(stats, 1 - alpha) }
}

/** Type-7 quantile of already sorted values (same definition as stats.ts `quantile`). */
function sortedQuantile(sorted: Float64Array, p: number): number {
  const h = (sorted.length - 1) * p
  const lo = Math.floor(h)
  const hi = Math.min(lo + 1, sorted.length - 1)
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo])
}

function nextPresent(sorted: Float64Array, counts: Uint32Array, j: number): number {
  for (let k = j + 1; k < counts.length; k++) if (counts[k] > 0) return sorted[k]
  return sorted[j]
}

const byNumber = (a: number, b: number) => a - b
const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

function uniqueSorted<T>(values: Iterable<T>, compare: (a: T, b: T) => number): T[] {
  return [...new Set(values)].sort(compare)
}

function driveMapKey(gridWidth: number, mapId: string, sc: number | null, sr: number | null, gc: number | null, gr: number | null): string {
  return `${gridWidth}|${mapId}|${sc},${sr}|${gc},${gr}`
}

function ratio(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator === 0) return null
  return numerator / denominator
}

interface PairedRatio {
  readonly gridSize: number
  readonly density: number
  readonly expanded: number | null
  readonly time: number | null
}

export function summarize(data: ExperimentData, filter: AnalyticsFilter): AnalyticsSummary {
  const sizeSet = new Set(filter.gridSizes)
  const densitySet = new Set(filter.densities)
  const keySet = new Set(filter.algorithmKeys)
  const sizeOk = (size: number) => sizeSet.size === 0 || sizeSet.has(size)
  const densityOk = (density: number) => densitySet.size === 0 || densitySet.has(density)
  const keyOk = (key: string) => keySet.size === 0 || keySet.has(key)

  const available = {
    gridSizes: uniqueSorted(
      data.maps.map((m) => m.grid_width),
      byNumber,
    ),
    densities: uniqueSorted(
      data.maps.map((m) => m.obstacle_density),
      byNumber,
    ),
    algorithmKeys: uniqueSorted(
      data.planning.map((r) => r.algorithm_key),
      byKey,
    ),
  }

  const maps = data.maps.filter((m) => sizeOk(m.grid_width) && densityOk(m.obstacle_density))
  const mapBySeed = new Map<number, MapRecord>()
  for (const m of maps) mapBySeed.set(m.random_seed, m)
  const planning = data.planning.filter((r) => mapBySeed.has(r.random_seed) && keyOk(r.algorithm_key))

  const mapByDriveKey = new Map<string, MapRecord>()
  for (const m of maps) {
    if (m.generation_status !== 'ok') continue
    const key = driveMapKey(m.grid_width, m.map_id, m.start_col, m.start_row, m.goal_col, m.goal_row)
    if (!mapByDriveKey.has(key)) mapByDriveKey.set(key, m)
  }
  const drives = data.drives.filter((d) => mapByDriveKey.has(driveMapKey(d.grid_width, d.map_id, d.start_col, d.start_row, d.goal_col, d.goal_row)))

  const counts: AnalyticsCounts = {
    maps: maps.length,
    mapsFailed: maps.filter((m) => m.generation_status === 'failed').length,
    reachableMaps: maps.filter((m) => m.reachable === true).length,
    planningRows: planning.length,
    planningErrors: planning.filter((r) => r.termination_reason === 'error').length,
    drives: drives.length,
    drivesArrived: drives.filter((d) => d.arrival_success).length,
  }

  const sizes = uniqueSorted(
    maps.map((m) => m.grid_width),
    byNumber,
  )
  const densities = uniqueSorted(
    maps.map((m) => m.obstacle_density),
    byNumber,
  )

  const cachedMedian = cachedMedianFor(data)
  return {
    counts,
    available,
    reachability: reachabilityCells(maps, sizes, densities),
    ratios: ratioCells(cachedMedian, data.planning, mapBySeed, available.algorithmKeys.filter(keyOk), sizes, densities),
    quality: qualityCells(planning, mapBySeed, available.algorithmKeys.filter(keyOk), sizes),
    driveDistanceRatio: cachedMedian(`drive|${sizes.join(',')}|${densities.join(',')}`, () => driveDistanceRatios(drives)),
  }
}

function reachabilityCells(maps: readonly MapRecord[], sizes: readonly number[], densities: readonly number[]): ReachabilityCell[] {
  const cells: ReachabilityCell[] = []
  for (const gridSize of sizes) {
    for (const density of densities) {
      const ok = maps.filter((m) => m.grid_width === gridSize && m.obstacle_density === density && m.generation_status === 'ok')
      const reachable = ok.filter((m) => m.reachable === true).length
      const total = ok.length
      const { low, high } = wilsonInterval(reachable, total)
      cells.push({ gridSize, density, reachable, total, rate: total === 0 ? null : reachable / total, wilsonLow: low, wilsonHigh: high })
    }
  }
  return cells
}

/** Rows of reachable (filtered) maps keyed by seed, then algorithm_key. Error rows are dropped. */
function rowsOnReachableMaps(planning: readonly PlanningRecord[], mapBySeed: ReadonlyMap<number, MapRecord>): Map<number, Map<string, PlanningRecord>> {
  const bySeed = new Map<number, Map<string, PlanningRecord>>()
  for (const row of planning) {
    if (mapBySeed.get(row.random_seed)?.reachable !== true || !row.path_found) continue
    let rows = bySeed.get(row.random_seed)
    if (!rows) bySeed.set(row.random_seed, (rows = new Map()))
    rows.set(row.algorithm_key, row)
  }
  return bySeed
}

/**
 * Bootstrap CIs are the expensive part of a summary (≈ resamples × n random draws per cell), so
 * they are memoised per dataset. A cell's values are fully determined by the dataset, the
 * algorithm, the metric and the sizes × densities it pools, which is what the key encodes.
 * ExperimentData is readonly, so a cached entry can never go stale.
 */
const ciCache = new WeakMap<ExperimentData, Map<string, MedianWithCi>>()

type CachedMedian = (key: string, values: () => number[]) => MedianWithCi

function cachedMedianFor(data: ExperimentData): CachedMedian {
  let cache = ciCache.get(data)
  if (!cache) ciCache.set(data, (cache = new Map()))
  const store = cache
  return (key, values) => {
    const hit = store.get(key)
    if (hit) return hit
    const result = medianWithCi(values())
    store.set(key, result)
    return result
  }
}

function ratioCells(
  cachedMedian: CachedMedian,
  allPlanning: readonly PlanningRecord[],
  mapBySeed: ReadonlyMap<number, MapRecord>,
  keys: readonly string[],
  sizes: readonly number[],
  densities: readonly number[],
): RatioCell[] {
  // All algorithms are read here, not only the filtered ones: Dijkstra is always the baseline.
  const bySeed = rowsOnReachableMaps(allPlanning, mapBySeed)
  const cells: RatioCell[] = []
  for (const algorithmKey of keys) {
    if (algorithmKey === BASELINE_KEY) continue
    const pairs: PairedRatio[] = []
    for (const [seed, rows] of bySeed) {
      const row = rows.get(algorithmKey)
      const base = rows.get(BASELINE_KEY)
      if (!row || !base) continue
      const map = mapBySeed.get(seed) as MapRecord
      pairs.push({
        gridSize: map.grid_width,
        density: map.obstacle_density,
        expanded: ratio(row.nodes_expanded, base.nodes_expanded),
        time: ratio(row.planning_time_ms_median, base.planning_time_ms_median),
      })
    }
    const cell = (gridSize: number | null, density: number | null): RatioCell => {
      const subset = () => pairs.filter((p) => (gridSize === null || p.gridSize === gridSize) && (density === null || p.density === density))
      const key = `${algorithmKey}|${gridSize ?? sizes.join(',')}|${density ?? densities.join(',')}`
      return {
        algorithmKey,
        gridSize,
        density,
        nodesExpanded: cachedMedian(`expanded|${key}`, () => subset().flatMap((p) => (p.expanded === null ? [] : [p.expanded]))),
        planningTimeMs: cachedMedian(`time|${key}`, () => subset().flatMap((p) => (p.time === null ? [] : [p.time]))),
      }
    }
    for (const gridSize of sizes) for (const density of densities) cells.push(cell(gridSize, density))
    for (const gridSize of sizes) cells.push(cell(gridSize, null))
    // Density curve with all (filtered) sizes pooled, for the "all sizes" chart view.
    for (const density of densities) cells.push(cell(null, density))
    cells.push(cell(null, null))
  }
  return cells
}

function qualityCells(planning: readonly PlanningRecord[], mapBySeed: ReadonlyMap<number, MapRecord>, keys: readonly string[], sizes: readonly number[]): QualityCell[] {
  const gaps = new Map<string, { gridSize: number; gap: number }[]>()
  for (const [, rows] of rowsOnReachableMaps(planning, mapBySeed)) {
    for (const [key, row] of rows) {
      if (row.optimality_gap === null) continue
      const list = gaps.get(key) ?? []
      list.push({ gridSize: row.grid_width, gap: Math.max(0, row.optimality_gap) })
      gaps.set(key, list)
    }
  }
  const cells: QualityCell[] = []
  for (const algorithmKey of keys) {
    const all = gaps.get(algorithmKey) ?? []
    const cell = (gridSize: number | null): QualityCell => {
      const values = all.filter((g) => gridSize === null || g.gridSize === gridSize).map((g) => g.gap)
      const n = values.length
      if (n === 0) return { algorithmKey, gridSize, n, shareSuboptimal: null, meanGap: null, maxGap: null }
      let sum = 0
      let max = 0
      let suboptimal = 0
      for (const gap of values) {
        sum += gap
        if (gap > max) max = gap
        if (gap > GAP_TOLERANCE) suboptimal++
      }
      return { algorithmKey, gridSize, n, shareSuboptimal: suboptimal / n, meanGap: sum / n, maxGap: max }
    }
    for (const gridSize of sizes) cells.push(cell(gridSize))
    cells.push(cell(null))
  }
  return cells
}

function driveDistanceRatios(drives: readonly DriveRun[]): number[] {
  const ratios: number[] = []
  for (const d of drives) {
    if (!d.arrival_success) continue
    const r = ratio(d.total_distance_m, d.planned_path_length_m)
    if (r !== null) ratios.push(r)
  }
  return ratios
}
