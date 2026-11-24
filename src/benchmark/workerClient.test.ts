import { describe, expect, it } from 'vitest'
import type { ExperimentData, WorkerRequest, WorkerResponse } from './analytics'
import type { BenchmarkConfig } from './schema'
import { attachBenchmarkWorker, isAbortError, type WorkerLike, type WorkerProgress } from './workerClient'

const CONFIG = { experiment_id: 'client-test' } as BenchmarkConfig

class FakeWorker implements WorkerLike {
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: ((event: MessageEvent) => void) | null = null
  readonly sent: WorkerRequest[] = []
  terminated = 0

  postMessage(message: WorkerRequest): void {
    this.sent.push(message)
  }
  terminate(): void {
    this.terminated++
  }
  emit(message: WorkerResponse): void {
    this.onmessage?.({ data: message } as MessageEvent<WorkerResponse>)
  }
}

function start() {
  const worker = new FakeWorker()
  const progress: WorkerProgress[] = []
  const handle = attachBenchmarkWorker(worker, CONFIG, '1.2.3', (p) => progress.push(p))
  return { worker, progress, handle }
}

const DATA = { source: 'browser' } as ExperimentData

describe('attachBenchmarkWorker', () => {
  it('sends one run request with the app version', () => {
    const { worker } = start()
    expect(worker.sent).toEqual([{ type: 'run', config: CONFIG, appVersion: '1.2.3' }])
  })

  it('forwards progress and resolves on done, then terminates the worker', async () => {
    const { worker, progress, handle } = start()
    worker.emit({ type: 'progress', phase: 'warmup', done: 1, total: 2 })
    worker.emit({ type: 'progress', phase: 'maps', done: 0, total: 5 })
    worker.emit({ type: 'done', data: DATA, files: { 'maps.csv': 'x' } })
    await expect(handle.done).resolves.toEqual({ data: DATA, files: { 'maps.csv': 'x' } })
    expect(progress).toEqual([
      { phase: 'warmup', done: 1, total: 2 },
      { phase: 'maps', done: 0, total: 5 },
    ])
    expect(worker.terminated).toBe(1)
    expect(worker.onmessage).toBeNull()
  })

  it('rejects with the worker error message', async () => {
    const { worker, handle } = start()
    worker.emit({ type: 'error', message: 'RangeError: boom' })
    await expect(handle.done).rejects.toThrow('RangeError: boom')
    expect(worker.terminated).toBe(1)
  })

  it('rejects when the worker script itself fails', async () => {
    const { worker, handle } = start()
    let prevented = false
    worker.onerror?.({ message: 'SyntaxError in worker', preventDefault: () => (prevented = true) } as unknown as ErrorEvent)
    await expect(handle.done).rejects.toThrow(/SyntaxError in worker/)
    expect(prevented).toBe(true)
  })

  it('cancel terminates the worker and rejects with an AbortError; later messages are ignored', async () => {
    const { worker, progress, handle } = start()
    handle.cancel()
    const error = await handle.done.catch((e: unknown) => e)
    expect(isAbortError(error)).toBe(true)
    expect(worker.terminated).toBe(1)
    worker.emit({ type: 'progress', phase: 'maps', done: 1, total: 2 })
    worker.emit({ type: 'done', data: DATA, files: {} })
    expect(progress).toEqual([])
    // Cancelling twice or after completion is a no-op.
    handle.cancel()
    expect(worker.terminated).toBe(1)
  })

  it('cancel after done does not change the result', async () => {
    const { worker, handle } = start()
    worker.emit({ type: 'done', data: DATA, files: {} })
    handle.cancel()
    await expect(handle.done).resolves.toMatchObject({ data: DATA })
    expect(worker.terminated).toBe(1)
  })

  it('isAbortError only matches aborts', () => {
    expect(isAbortError(new Error('x'))).toBe(false)
    expect(isAbortError(new DOMException('x', 'AbortError'))).toBe(true)
    expect(isAbortError('AbortError')).toBe(false)
  })
})
