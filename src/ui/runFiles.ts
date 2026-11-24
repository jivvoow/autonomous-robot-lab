import type { ExperimentData } from '../benchmark/analytics'

/*
 * The download files of a browser run, keyed by the run's data object. Experiments registers them
 * before handing the data to App; Analytics looks them up for the same object, so both views offer
 * exactly the bytes the worker produced without widening the views' props.
 */
const filesByRun = new WeakMap<ExperimentData, Readonly<Record<string, string>>>()

export function registerRunFiles(data: ExperimentData, files: Readonly<Record<string, string>>): void {
  filesByRun.set(data, files)
}

export function runFiles(data: ExperimentData): Readonly<Record<string, string>> | null {
  return filesByRun.get(data) ?? null
}

export function mimeTypeOf(fileName: string): string {
  return fileName.endsWith('.json') ? 'application/json' : 'text/csv'
}
