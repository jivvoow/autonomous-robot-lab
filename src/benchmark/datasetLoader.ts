import type { ExperimentData } from './analytics'
import { DatasetError, parseExperimentFiles } from './records'
import drivesUrl from '../../data/benchmarks/bench-full-s20261124/drives.csv?url&no-inline'
import experimentUrl from '../../data/benchmarks/bench-full-s20261124/experiment.json?url&no-inline'
import mapsUrl from '../../data/benchmarks/bench-full-s20261124/maps.csv?url&no-inline'
import planningUrl from '../../data/benchmarks/bench-full-s20261124/planning.csv?url&no-inline'
import timingsUrl from '../../data/benchmarks/bench-full-s20261124/timings.csv?url&no-inline'

/*
 * Loads the committed benchmark experiment for the Analytics view.
 * The files are imported with `?url&no-inline`, so Vite always emits them as hashed static
 * assets (even experiment.json, which `?url` alone would inline as a data URI because it is
 * under the inline size limit) that are fetched only when loadCommittedDataset runs.
 * Parsing lives in records.ts (no asset imports, so the benchmark worker can use it too).
 */

export { DatasetError, parseExperimentFiles, parseExperimentJson, type ExperimentFiles } from './records'

/** File name → asset URL of the committed dataset, for download links. */
export const COMMITTED_DATASET_FILES: Readonly<Record<string, string>> = Object.freeze({
  'experiment.json': experimentUrl,
  'maps.csv': mapsUrl,
  'planning.csv': planningUrl,
  'timings.csv': timingsUrl,
  'drives.csv': drivesUrl,
})

async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new DatasetError(`failed to load ${url}: HTTP ${response.status}`)
  return response.text()
}

/** Fetches and parses the committed dataset (timings are not loaded: `timings` is empty). */
export async function loadCommittedDataset(signal?: AbortSignal): Promise<ExperimentData> {
  const [experimentJson, mapsCsv, planningCsv, drivesCsv] = await Promise.all([
    fetchText(experimentUrl, signal),
    fetchText(mapsUrl, signal),
    fetchText(planningUrl, signal),
    fetchText(drivesUrl, signal),
  ])
  return parseExperimentFiles({ experimentJson, mapsCsv, planningCsv, drivesCsv }, 'committed')
}
