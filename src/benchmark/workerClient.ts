import type { ExperimentData, WorkerRequest, WorkerResponse } from './analytics'
import type { BenchmarkConfig } from './schema'

/*
 * Main-thread side of the benchmark worker. One worker per run: it is terminated when the run
 * finishes, fails or is cancelled, so a cancelled benchmark stops consuming CPU immediately.
 */

export interface WorkerProgress {
  phase: 'warmup' | 'maps'
  done: number
  total: number
}

export interface WorkerRunHandle {
  readonly done: Promise<{ data: ExperimentData; files: Readonly<Record<string, string>> }>
  cancel(): void
}

/** The subset of Worker used here, so tests can pass a fake. */
export interface WorkerLike {
  postMessage(message: WorkerRequest): void
  terminate(): void
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  onmessageerror: ((event: MessageEvent) => void) | null
}

export function startBenchmarkInWorker(config: BenchmarkConfig, onProgress: (p: WorkerProgress) => void): WorkerRunHandle {
  const worker = new Worker(new URL('./benchmark.worker.ts', import.meta.url), { type: 'module' })
  return attachBenchmarkWorker(worker as unknown as WorkerLike, config, __APP_VERSION__, onProgress)
}

/** True for the rejection of a cancelled run. */
export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/** Sends the run request to `worker` and wires its responses to a handle. Exported for tests. */
export function attachBenchmarkWorker(worker: WorkerLike, config: BenchmarkConfig, appVersion: string, onProgress: (p: WorkerProgress) => void): WorkerRunHandle {
  let settled = false
  let resolveRun!: (value: { data: ExperimentData; files: Readonly<Record<string, string>> }) => void
  let rejectRun!: (reason: Error) => void
  const done = new Promise<{ data: ExperimentData; files: Readonly<Record<string, string>> }>((resolve, reject) => {
    resolveRun = resolve
    rejectRun = reject
  })

  const finish = (outcome: () => void) => {
    if (settled) return
    settled = true
    worker.onmessage = null
    worker.onerror = null
    worker.onmessageerror = null
    worker.terminate()
    outcome()
  }

  worker.onmessage = (event) => {
    const message = event.data
    switch (message.type) {
      case 'progress':
        if (!settled) onProgress({ phase: message.phase, done: message.done, total: message.total })
        break
      case 'done':
        finish(() => resolveRun({ data: message.data, files: message.files }))
        break
      case 'error':
        finish(() => rejectRun(new Error(message.message)))
        break
    }
  }
  worker.onerror = (event) => {
    event.preventDefault()
    finish(() => rejectRun(new Error(`benchmark worker failed: ${event.message || 'unknown error'}`)))
  }
  worker.onmessageerror = () => finish(() => rejectRun(new Error('benchmark worker sent a message that could not be read')))

  const request: WorkerRequest = { type: 'run', config, appVersion }
  worker.postMessage(request)

  return {
    done,
    cancel: () => finish(() => rejectRun(new DOMException('benchmark cancelled', 'AbortError'))),
  }
}
