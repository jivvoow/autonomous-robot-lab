import { describe, expect, it } from 'vitest'
import type { WorkerRequest, WorkerResponse } from './analytics'
import { parseExperimentFiles } from './datasetLoader'
import { BENCHMARK_SCHEMA_VERSION, type BenchmarkConfig } from './schema'
import { handleWorkerRequest, PROGRESS_INTERVAL_MS, type WorkerHost } from './workerProtocol'

const CONFIG: BenchmarkConfig = {
  experiment_id: 'worker-test',
  base_seed: 5,
  grid_sizes: [6, 10],
  cell_size_m: 0.5,
  obstacle_densities: [0.1, 0.4],
  maps_per_condition: 3,
  algorithms: [{ algorithm: 'astar' }, { algorithm: 'dijkstra' }, { algorithm: 'weighted-astar', weight: 2 }],
  warmup_searches: 2,
  timing_repeats: 2,
  min_batch_ms: 1,
  max_batch_iterations: 5,
  run_drives: true,
}

/** Deterministic host: the clock advances `step` ms per call; the wall clock is fixed. */
function fakeHost(step = 0.37): WorkerHost {
  let t = 0
  return {
    now: () => (t += step),
    wallClock: () => new Date('2026-11-24T00:00:00.000Z'),
    userAgent: 'test-agent',
  }
}

function run(request: WorkerRequest, host = fakeHost()): WorkerResponse[] {
  const messages: WorkerResponse[] = []
  handleWorkerRequest(request, (message) => messages.push(message), host)
  return messages
}

const request: WorkerRequest = { type: 'run', config: CONFIG, appVersion: '9.9.9' }

describe('handleWorkerRequest', () => {
  const messages = run(request)
  const last = messages[messages.length - 1]

  it('posts progress, then exactly one done as the last message', () => {
    expect(messages.filter((m) => m.type === 'done' || m.type === 'error')).toHaveLength(1)
    expect(last.type).toBe('done')
    expect(messages.slice(0, -1).every((m) => m.type === 'progress')).toBe(true)
  })

  it('throttles progress but always sends phase changes and the final count of each phase', () => {
    const progress = messages.filter((m): m is Extract<WorkerResponse, { type: 'progress' }> => m.type === 'progress')
    const phases = progress.map((p) => p.phase)
    expect(phases[0]).toBe('warmup')
    expect(phases.indexOf('maps')).toBeGreaterThan(0)
    // Phases don't interleave.
    expect(phases.lastIndexOf('warmup')).toBeLessThan(phases.indexOf('maps'))
    const lastMaps = progress.filter((p) => p.phase === 'maps').at(-1)
    expect(lastMaps).toEqual({ type: 'progress', phase: 'maps', done: 12, total: 12 })
    const lastWarmup = progress.filter((p) => p.phase === 'warmup').at(-1)
    expect(lastWarmup?.done).toBe(lastWarmup?.total)
    // With a 0.37 ms/call clock the whole run is far less than many intervals: few messages.
    expect(progress.length).toBeLessThan(12)
    // Done counts never go backwards within a phase.
    for (let i = 1; i < progress.length; i++) {
      if (progress[i].phase === progress[i - 1].phase) expect(progress[i].done).toBeGreaterThanOrEqual(progress[i - 1].done)
    }
  })

  it('sends every progress update when the clock is slower than the interval', () => {
    const progress = run(request, fakeHost(PROGRESS_INTERVAL_MS)).filter((m) => m.type === 'progress')
    // warmup: 0 + one per algorithm; maps: 0..12.
    expect(progress).toHaveLength(1 + 3 + 13)
  })

  it('returns all five files and typed data that equals the files parsed back', () => {
    if (last.type !== 'done') throw new Error('expected done')
    expect(Object.keys(last.files).sort()).toEqual(['drives.csv', 'experiment.json', 'maps.csv', 'planning.csv', 'timings.csv'])
    const reparsed = parseExperimentFiles(
      {
        experimentJson: last.files['experiment.json'],
        mapsCsv: last.files['maps.csv'],
        planningCsv: last.files['planning.csv'],
        drivesCsv: last.files['drives.csv'],
        timingsCsv: last.files['timings.csv'],
      },
      'browser',
    )
    expect(last.data).toEqual(reparsed)
    expect(last.data.source).toBe('browser')
    expect(last.data.timings.length).toBe(last.data.experiment.counts.timing_samples)
    expect(last.data.timings.length).toBeGreaterThan(0)
    // Drives carry no layout snapshot (kept small for postMessage).
    expect(last.data.drives.every((d) => !('map' in d))).toBe(true)
  })

  it('records browser metadata and nulls for Node-only environment fields', () => {
    if (last.type !== 'done') throw new Error('expected done')
    const { experiment } = last.data
    expect(experiment.schema_version).toBe(BENCHMARK_SCHEMA_VERSION)
    expect(experiment.config).toEqual(CONFIG)
    expect(experiment.started_at).toBe('2026-11-24T00:00:00.000Z')
    expect(experiment.environment).toEqual({
      app_version: '9.9.9',
      git_commit: null,
      git_dirty: null,
      node_version: null,
      os: null,
      cpu: null,
      user_agent: 'test-agent',
      clock: 'performance.now',
    })
    expect(last.files['experiment.json'].endsWith('}\n')).toBe(true)
  })

  it('produces identical files for identical input (deterministic apart from timing)', () => {
    const again = run(request).at(-1)
    if (last.type !== 'done' || again?.type !== 'done') throw new Error('expected done')
    // The fake clock is deterministic too, so even the timing columns repeat.
    expect(again.files).toEqual(last.files)
  })

  it('reports an invalid config as an error message, not a throw', () => {
    const bad = run({ type: 'run', config: { ...CONFIG, grid_sizes: [0] }, appVersion: 'x' })
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ type: 'error' })
    if (bad[0].type === 'error') expect(bad[0].message).toMatch(/grid size 0/)
  })

  it('reports a broken clock as an error', () => {
    const host: WorkerHost = { ...fakeHost(), now: () => Number.NaN }
    const out = run(request, host)
    expect(out.at(-1)).toMatchObject({ type: 'error' })
    expect(out.some((m) => m.type === 'done')).toBe(false)
  })

  it('rejects unknown request types', () => {
    const out = run({ type: 'stop' } as unknown as WorkerRequest)
    expect(out).toEqual([{ type: 'error', message: 'unknown request type: stop' }])
  })
})
