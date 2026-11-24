import { datasetToJson, runsToCsv, samplesToCsv } from '../telemetry/export'
import type { DriveDataset } from '../telemetry/schema'

/** Saves text as a file through a temporary object URL (no server involved). */
export function downloadText(fileName: string, content: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: `${mimeType};charset=utf-8` }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  // Revoke on the next tick so the download has started.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export type ExportFormat = 'json' | 'csv'

/**
 * Downloads a drive dataset: one JSON file with everything, or `runs.csv` + `samples.csv`
 * (CSV omits the per-run obstacle lists; see docs/DATA_SCHEMA.md).
 */
export function downloadDriveDataset(dataset: DriveDataset, format: ExportFormat, stamp: string): void {
  const base = `robot-lab-drives-${stamp}`
  if (format === 'json') {
    downloadText(`${base}.json`, datasetToJson(dataset), 'application/json')
    return
  }
  downloadText(`${base}-runs.csv`, runsToCsv(dataset.runs), 'text/csv')
  downloadText(`${base}-samples.csv`, samplesToCsv(dataset.samples), 'text/csv')
}
