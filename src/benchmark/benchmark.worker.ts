import type { WorkerRequest, WorkerResponse } from './analytics'
import { handleWorkerRequest } from './workerProtocol'

/*
 * Web Worker entry: runs the benchmark off the main thread. All logic is in workerProtocol.ts.
 * The app is compiled with the DOM lib only, so the worker global scope gets a narrow local type
 * instead of adding the WebWorker lib to the shared tsconfig.
 */

interface WorkerScope {
  postMessage(message: WorkerResponse): void
  addEventListener(type: 'message', listener: (event: MessageEvent<WorkerRequest>) => void): void
}

const scope = self as unknown as WorkerScope

scope.addEventListener('message', (event) => {
  handleWorkerRequest(event.data, (message) => scope.postMessage(message), {
    now: () => performance.now(),
    wallClock: () => new Date(),
    userAgent: typeof navigator === 'undefined' ? null : navigator.userAgent,
  })
})
