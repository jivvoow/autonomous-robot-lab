import { afterEach, describe, expect, it, vi } from 'vitest'
import drivesCsv from '../../data/benchmarks/bench-full-s20261124/drives.csv?raw'
import experimentJson from '../../data/benchmarks/bench-full-s20261124/experiment.json?raw'
import mapsCsv from '../../data/benchmarks/bench-full-s20261124/maps.csv?raw'
import planningCsv from '../../data/benchmarks/bench-full-s20261124/planning.csv?raw'
import timingsCsv from '../../data/benchmarks/bench-full-s20261124/timings.csv?raw'
import { COMMITTED_DATASET_FILES, DatasetError, loadCommittedDataset, parseExperimentFiles, parseExperimentJson } from './datasetLoader'
import { CsvFormatError } from './records'

const FILES = { experimentJson, mapsCsv, planningCsv, drivesCsv }

function editedExperiment(edit: (value: Record<string, unknown>) => void): string {
  const value = JSON.parse(experimentJson) as Record<string, unknown>
  edit(value)
  return JSON.stringify(value)
}

describe('parseExperimentFiles', () => {
  it('parses the committed dataset, with and without timings', () => {
    const data = parseExperimentFiles(FILES, 'committed')
    expect(data.source).toBe('committed')
    expect(data.experiment.config.experiment_id).toBe('bench-full-s20261124')
    expect(data.maps).toHaveLength(600)
    expect(data.planning).toHaveLength(3000)
    expect(data.drives).toHaveLength(600)
    expect(data.timings).toEqual([])
    const withTimings = parseExperimentFiles({ ...FILES, timingsCsv }, 'browser')
    expect(withTimings.source).toBe('browser')
    expect(withTimings.timings).toHaveLength(30000)
  })

  it('rejects row counts that disagree with experiment.json', () => {
    const lines = mapsCsv.trimEnd().split('\n')
    expect(() => parseExperimentFiles({ ...FILES, mapsCsv: lines.slice(0, -1).join('\n') + '\n' }, 'committed')).toThrow(/maps.csv: 599 rows/)
    expect(() => parseExperimentFiles({ ...FILES, timingsCsv: timingsCsv.split('\n').slice(0, 11).join('\n') + '\n' }, 'committed')).toThrow(
      /timings.csv: 10 rows/,
    )
  })

  it('rejects rows from another experiment', () => {
    const other = editedExperiment((v) => {
      ;(v.config as Record<string, unknown>).experiment_id = 'other'
    })
    expect(() => parseExperimentFiles({ ...FILES, experimentJson: other }, 'committed')).toThrow(/experiment "bench-full-s20261124" in a dataset of "other"/)
  })

  it('passes CSV format errors through', () => {
    expect(() => parseExperimentFiles({ ...FILES, drivesCsv: 'run_id\n' }, 'committed')).toThrow(CsvFormatError)
  })
})

describe('parseExperimentJson', () => {
  it('accepts the committed file', () => {
    expect(parseExperimentJson(experimentJson).counts.timing_samples).toBe(30000)
  })

  it.each<[string, string]>([
    ['not JSON', '{'],
    ['an array', '[]'],
    ['an incompatible schema major', editedExperiment((v) => (v.schema_version = '2.0.0'))],
    ['a missing config', editedExperiment((v) => delete v.config)],
    ['a non-numeric grid size', editedExperiment((v) => ((v.config as Record<string, unknown>).grid_sizes = ['20']))],
    ['an unknown algorithm', editedExperiment((v) => ((v.config as Record<string, unknown>).algorithms = [{ algorithm: 'bfs' }]))],
    ['an invalid config value', editedExperiment((v) => ((v.config as Record<string, unknown>).base_seed = -1))],
    ['a negative count', editedExperiment((v) => ((v.counts as Record<string, unknown>).maps = -1))],
    ['a non-string environment field', editedExperiment((v) => ((v.environment as Record<string, unknown>).os = 3))],
  ])('rejects %s', (_name, text) => {
    expect(() => parseExperimentJson(text)).toThrow()
  })

  it('throws DatasetError for shape problems', () => {
    expect(() => parseExperimentJson('[]')).toThrow(DatasetError)
  })
})

describe('loadCommittedDataset', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const textByUrl = new Map<string, string>([
    [COMMITTED_DATASET_FILES['experiment.json'], experimentJson],
    [COMMITTED_DATASET_FILES['maps.csv'], mapsCsv],
    [COMMITTED_DATASET_FILES['planning.csv'], planningCsv],
    [COMMITTED_DATASET_FILES['drives.csv'], drivesCsv],
    [COMMITTED_DATASET_FILES['timings.csv'], timingsCsv],
  ])

  it('lists every committed file with a distinct URL', () => {
    expect(Object.keys(COMMITTED_DATASET_FILES).sort()).toEqual(['drives.csv', 'experiment.json', 'maps.csv', 'planning.csv', 'timings.csv'])
    expect(textByUrl.size).toBe(5)
  })

  it('fetches everything except timings.csv and parses it', async () => {
    const fetched: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      fetched.push(url)
      const text = textByUrl.get(url)
      return text === undefined ? new Response('missing', { status: 404 }) : new Response(text)
    })
    const data = await loadCommittedDataset()
    expect(data.source).toBe('committed')
    expect(data.maps).toHaveLength(600)
    expect(data.timings).toEqual([])
    expect(fetched).not.toContain(COMMITTED_DATASET_FILES['timings.csv'])
    expect(fetched).toHaveLength(4)
  })

  it('reports HTTP errors', async () => {
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 404 }))
    await expect(loadCommittedDataset()).rejects.toThrow(/HTTP 404/)
  })
})
