import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ExperimentData } from '../../benchmark/analytics'
import { algorithmKey } from '../../benchmark/runner'
import type { AlgorithmConfig, BenchmarkConfig } from '../../benchmark/schema'
import { isAbortError, startBenchmarkInWorker, type WorkerProgress, type WorkerRunHandle } from '../../benchmark/workerClient'
import { algorithmStyle, formatCount, formatDensity, formatGrid } from '../algorithms'
import { Chip, FILE_BUTTON, FOCUS, LABEL, PAGE_COLUMN, PRIMARY_BUTTON, QUIET_BUTTON, SectionLabel, ViewPage } from '../controls'
import { downloadText } from '../download'
import { mimeTypeOf, registerRunFiles } from '../runFiles'

export interface ExperimentsViewProps {
  /** Called with the typed results when a browser run finishes. */
  onComplete: (data: ExperimentData) => void
  /** Switches to the Analytics view. */
  onOpenAnalytics: () => void
}

const GRID_SIZES = [20, 50, 100] as const
const DENSITIES = [0.05, 0.1, 0.2, 0.3, 0.4] as const
const ALGORITHMS: readonly AlgorithmConfig[] = [
  { algorithm: 'astar' },
  { algorithm: 'dijkstra' },
  { algorithm: 'weighted-astar', weight: 1.5 },
  { algorithm: 'weighted-astar', weight: 2 },
  { algorithm: 'weighted-astar', weight: 3 },
]

const DEFAULT_SEED = 20261124
const DEFAULT_REPEATS = 5
const DEFAULT_MAPS = 10
const MAPS_RANGE = { min: 1, max: 40 }
const REPEATS_RANGE = { min: 1, max: 20 }
const SEED_MAX = 2 ** 32 - 1

/** Not user-tunable in the browser: sensible values from the design, shown read-only on the form. */
const FIXED = {
  warmup_searches: 50,
  min_batch_ms: 2,
  max_batch_iterations: 10_000,
  cell_size_m: 0.5,
  run_drives: true,
} as const

/**
 * Above this many maps the Run button asks for a second click. The full Node design (600 maps,
 * 10 repeats) took about two minutes on a laptop; a quarter of it is still a coffee-length wait on a
 * phone, so a larger run should be a deliberate choice rather than a stray click.
 */
const CONFIRM_ABOVE_MAPS = 150

const ELAPSED_TICK_MS = 200

/** Monotonic ms clock for the elapsed display (only read from handlers and timers). */
function clock(): number {
  return performance.now()
}

interface FormState {
  sizes: readonly number[]
  densities: readonly number[]
  algorithms: readonly string[]
  maps: string
  seed: string
  repeats: string
}

const INITIAL_FORM: FormState = {
  sizes: [20, 50],
  densities: [...DENSITIES],
  algorithms: ALGORITHMS.map(algorithmKey),
  maps: String(DEFAULT_MAPS),
  seed: String(DEFAULT_SEED),
  repeats: String(DEFAULT_REPEATS),
}

type RunState =
  | { status: 'idle' }
  | { status: 'running'; progress: WorkerProgress | null; elapsedMs: number; maps: number }
  | { status: 'done'; data: ExperimentData; files: Readonly<Record<string, string>>; elapsedMs: number }
  | { status: 'error'; message: string; elapsedMs: number }
  | { status: 'cancelled'; elapsedMs: number }

function parseIntIn(text: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(text.trim())) return null
  const value = Number(text)
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null
}

interface Plan {
  config: BenchmarkConfig | null
  maps: number
  planningRows: number
  problems: string[]
}

function planFrom(form: FormState): Plan {
  const maps = parseIntIn(form.maps, MAPS_RANGE.min, MAPS_RANGE.max)
  const seed = parseIntIn(form.seed, 0, SEED_MAX)
  const repeats = parseIntIn(form.repeats, REPEATS_RANGE.min, REPEATS_RANGE.max)
  const problems: string[] = []
  if (form.sizes.length === 0) problems.push('Choose at least one grid size.')
  if (form.densities.length === 0) problems.push('Choose at least one obstacle density.')
  if (form.algorithms.length === 0) problems.push('Choose at least one algorithm.')
  if (maps === null) problems.push(`Maps per condition must be a whole number from ${MAPS_RANGE.min} to ${MAPS_RANGE.max}.`)
  if (seed === null) problems.push(`Seed must be a whole number from 0 to ${formatCount(SEED_MAX)}.`)
  if (repeats === null) problems.push(`Timing repeats must be a whole number from ${REPEATS_RANGE.min} to ${REPEATS_RANGE.max}.`)

  const mapCount = form.sizes.length * form.densities.length * (maps ?? 0)
  const algorithms = ALGORITHMS.filter((a) => form.algorithms.includes(algorithmKey(a)))
  const config: BenchmarkConfig | null =
    problems.length > 0 || maps === null || seed === null || repeats === null
      ? null
      : {
          // Filled in with a timestamp when the run starts.
          experiment_id: '',
          base_seed: seed,
          grid_sizes: GRID_SIZES.filter((s) => form.sizes.includes(s)),
          cell_size_m: FIXED.cell_size_m,
          obstacle_densities: DENSITIES.filter((d) => form.densities.includes(d)),
          maps_per_condition: maps,
          algorithms,
          warmup_searches: FIXED.warmup_searches,
          timing_repeats: repeats,
          min_batch_ms: FIXED.min_batch_ms,
          max_batch_iterations: FIXED.max_batch_iterations,
          run_drives: FIXED.run_drives,
        }
  return { config, maps: mapCount, planningRows: mapCount * algorithms.length, problems }
}

/** "browser-20261124-101530" in local time. */
function experimentId(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `browser-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function formatElapsed(ms: number): string {
  const totalSeconds = ms / 1000
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${seconds.toFixed(1).padStart(4, '0')}`
}

function toggleIn<T>(list: readonly T[], value: T, on: boolean): T[] {
  return on ? [...list.filter((v) => v !== value), value] : list.filter((v) => v !== value)
}

function Field({ label, hint, htmlFor, children }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  const Tag = htmlFor ? 'label' : 'span'
  return (
    <div className="grid gap-2 border-t border-line py-2.5 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-4">
      <div>
        <Tag htmlFor={htmlFor} className={`${LABEL} block pt-2 text-muted`}>
          {label}
        </Tag>
        {hint && <p className="mt-0.5 text-[11px] text-subtle">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

const INPUT = `h-8 w-28 rounded border border-line bg-surface px-2 font-mono text-xs text-fg tabular-nums ${FOCUS} aria-invalid:border-danger/70`

function NumberInput({ id, value, onChange, invalid }: { id: string; value: string; onChange: (v: string) => void; invalid: boolean }) {
  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      value={value}
      aria-invalid={invalid || undefined}
      aria-describedby={`${id}-range`}
      onChange={(event) => onChange(event.target.value)}
      className={INPUT}
    />
  )
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-[3px]">
      <dt className={`${LABEL} text-muted`}>{label}</dt>
      <dd className="font-mono text-xs text-fg tabular-nums">{children}</dd>
    </div>
  )
}

function ProgressBlock({ progress, elapsedMs, maps }: { progress: WorkerProgress | null; elapsedMs: number; maps: number }) {
  const phase = progress?.phase ?? 'warmup'
  const done = progress?.done ?? 0
  const total = progress?.total ?? 0
  const share = total > 0 ? done / total : 0
  const phaseLabel = phase === 'warmup' ? 'Warm-up' : 'Maps'
  const valueText = progress ? `${phaseLabel} ${done} of ${total}` : 'Starting worker'
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs">
        <span className="text-fg">
          <span className="font-mono text-[11px] text-subtle tabular-nums">{phase === 'warmup' ? '1/2' : '2/2'} </span>
          {progress ? (
            <>
              {phaseLabel}{' '}
              <span className="font-mono text-[11px] tabular-nums">
                {formatCount(done)}
                <span className="text-muted"> / {formatCount(total)}</span>
              </span>
            </>
          ) : (
            'Starting worker…'
          )}
        </span>
        <span className="font-mono text-muted tabular-nums">{formatElapsed(elapsedMs)}</span>
      </div>
      <div
        role="progressbar"
        aria-label="Benchmark progress"
        aria-valuemin={0}
        aria-valuemax={total || 1}
        aria-valuenow={done}
        aria-valuetext={valueText}
        className="mt-2 h-1 overflow-hidden rounded-full bg-line"
      >
        <div className="h-full origin-left bg-accent" style={{ transform: `scaleX(${share})` }} />
      </div>
      <p className="mt-1.5 text-[11px] text-subtle">
        {phase === 'warmup' ? `Untimed searches to settle the JIT, then ${formatCount(maps)} maps.` : 'Each map: correctness search, timed batches, headless drive.'}
      </p>
    </div>
  )
}

function ResultSummary({ data, elapsedMs }: { data: ExperimentData; elapsedMs: number }) {
  const failed = data.maps.filter((m) => m.generation_status === 'failed').length
  const reachable = data.maps.filter((m) => m.reachable === true).length
  const errors = data.planning.filter((r) => r.termination_reason === 'error').length
  const arrived = data.drives.filter((d) => d.arrival_success).length
  return (
    <dl>
      <Stat label="Maps">
        {formatCount(data.maps.length)}
        {failed > 0 && <span className="text-danger"> · {formatCount(failed)} failed</span>}
      </Stat>
      <Stat label="Reachable">
        {formatCount(reachable)}
        <span className="text-muted"> / {formatCount(data.maps.length)}</span>
      </Stat>
      <Stat label="Planning rows">{formatCount(data.planning.length)}</Stat>
      <Stat label="Errors">
        <span className={errors > 0 ? 'text-danger' : undefined}>{formatCount(errors)}</span>
      </Stat>
      <Stat label="Drives arrived">
        {formatCount(arrived)}
        <span className="text-muted"> / {formatCount(data.drives.length)}</span>
      </Stat>
      <Stat label="Wall time">{formatElapsed(elapsedMs)}</Stat>
    </dl>
  )
}

/**
 * Builds a BenchmarkConfig, runs it in a Web Worker and hands the result to Analytics.
 * All state lives here; App keeps the view mounted, so a run continues while another tab is shown.
 */
export function ExperimentsView({ onComplete, onOpenAnalytics }: ExperimentsViewProps) {
  const [form, setForm] = useState<FormState>(INITIAL_FORM)
  const [run, setRun] = useState<RunState>({ status: 'idle' })
  const [confirming, setConfirming] = useState(false)
  const handleRef = useRef<WorkerRunHandle | null>(null)
  const startRef = useRef(0)
  const ids = { maps: useId(), seed: useId(), repeats: useId() }

  const plan = planFrom(form)
  const running = run.status === 'running'
  const needsConfirm = plan.maps > CONFIRM_ABOVE_MAPS

  const update = (patch: Partial<FormState>) => {
    setForm((f) => ({ ...f, ...patch }))
    setConfirming(false)
  }

  // Elapsed time while running; the worker keeps the main thread free, so this keeps ticking.
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => {
      setRun((r) => (r.status === 'running' ? { ...r, elapsedMs: clock() - startRef.current } : r))
    }, ELAPSED_TICK_MS)
    return () => window.clearInterval(id)
  }, [running])

  // App never unmounts this view, but don't leave a worker behind if that changes.
  useEffect(() => () => handleRef.current?.cancel(), [])

  const start = () => {
    if (!plan.config || running) return
    if (needsConfirm && !confirming) {
      setConfirming(true)
      return
    }
    setConfirming(false)
    const config: BenchmarkConfig = { ...plan.config, experiment_id: experimentId(new Date()) }
    const elapsed = () => clock() - startRef.current
    startRef.current = clock()

    let handle: WorkerRunHandle
    try {
      handle = startBenchmarkInWorker(config, (progress) => {
        if (handleRef.current === handle) setRun((r) => (r.status === 'running' ? { ...r, progress } : r))
      })
    } catch (error) {
      setRun({ status: 'error', message: error instanceof Error ? error.message : String(error), elapsedMs: 0 })
      return
    }
    handleRef.current = handle
    setRun({ status: 'running', progress: null, elapsedMs: 0, maps: plan.maps })

    handle.done.then(
      ({ data, files }) => {
        if (handleRef.current !== handle) return
        handleRef.current = null
        registerRunFiles(data, files)
        setRun({ status: 'done', data, files, elapsedMs: elapsed() })
        onComplete(data)
      },
      (error: unknown) => {
        if (handleRef.current !== handle) return
        handleRef.current = null
        if (isAbortError(error)) setRun({ status: 'cancelled', elapsedMs: elapsed() })
        else setRun({ status: 'error', message: error instanceof Error ? error.message : String(error), elapsedMs: elapsed() })
      },
    )
  }

  const runLabel = running ? 'Running…' : confirming ? `Run ${formatCount(plan.maps)} maps` : 'Run benchmark'

  return (
    <ViewPage label="Experiments">
      <div className={`${PAGE_COLUMN} grid gap-x-12 gap-y-8 pt-5 pb-16 sm:pt-6 lg:grid-cols-[minmax(0,1fr)_340px]`}>
        <form
          aria-labelledby="experiment-form-title"
          onSubmit={(event) => {
            event.preventDefault()
            start()
          }}
        >
          <div className="mb-3 flex items-baseline justify-between gap-4">
            <h2 id="experiment-form-title" className="text-sm font-medium text-fg">
              Navigation benchmark
            </h2>
            <button type="button" disabled={running} onClick={() => update(INITIAL_FORM)} className={`${QUIET_BUTTON} -mr-2`}>
              Reset
            </button>
          </div>
          <p className="mb-4 max-w-xl text-xs leading-5 text-muted">
            Generates seeded random grid maps for every grid size × density, runs each selected planner on the same start
            and goal, and records correctness, timing batches and a headless A* drive per map — the same runner as{' '}
            <code className="font-mono text-[11px] text-fg">npm run bench</code>.
          </p>

          <fieldset disabled={running} className="min-w-0">
            <legend className="sr-only">Experiment configuration</legend>
            <Field label="Grid size" hint="Cells, 0.5 m each">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Grid size">
                {GRID_SIZES.map((size) => (
                  <Chip key={size} checked={form.sizes.includes(size)} onChange={(on) => update({ sizes: toggleIn(form.sizes, size, on) })}>
                    {formatGrid(size)}
                  </Chip>
                ))}
              </div>
            </Field>
            <Field label="Obstacle density">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Obstacle density">
                {DENSITIES.map((density) => (
                  <Chip
                    key={density}
                    checked={form.densities.includes(density)}
                    onChange={(on) => update({ densities: toggleIn(form.densities, density, on) })}
                  >
                    {formatDensity(density)}
                  </Chip>
                ))}
              </div>
            </Field>
            <Field label="Algorithms" hint="Dijkstra is the ratio baseline">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Algorithms">
                {ALGORITHMS.map((config) => {
                  const key = algorithmKey(config)
                  const style = algorithmStyle(key)
                  return (
                    <Chip key={key} checked={form.algorithms.includes(key)} onChange={(on) => update({ algorithms: toggleIn(form.algorithms, key, on) })}>
                      <span aria-hidden className={`h-0.5 w-3 ${style.swatch}`} />
                      <span className="font-sans">{style.label}</span>
                    </Chip>
                  )
                })}
              </div>
              {!form.algorithms.includes('dijkstra') && form.algorithms.length > 0 && (
                <p className="mt-2 text-xs text-muted">
                  Without Dijkstra, Analytics can't show work ratios for this run (optimality gaps still use the reference search).
                </p>
              )}
            </Field>
            <Field label="Maps per condition" htmlFor={ids.maps}>
              <div className="flex items-center gap-3">
                <NumberInput
                  id={ids.maps}
                  value={form.maps}
                  onChange={(maps) => update({ maps })}
                  invalid={parseIntIn(form.maps, MAPS_RANGE.min, MAPS_RANGE.max) === null}
                />
                <span id={`${ids.maps}-range`} className="font-mono text-[11px] text-subtle tabular-nums">
                  {MAPS_RANGE.min}–{MAPS_RANGE.max}
                </span>
              </div>
            </Field>
            <Field label="Seed" htmlFor={ids.seed}>
              <div className="flex items-center gap-3">
                <NumberInput id={ids.seed} value={form.seed} onChange={(seed) => update({ seed })} invalid={parseIntIn(form.seed, 0, SEED_MAX) === null} />
                <span id={`${ids.seed}-range`} className="text-[11px] text-subtle">
                  Same seed → same maps
                </span>
              </div>
            </Field>
            <Field label="Timing repeats" htmlFor={ids.repeats}>
              <div className="flex items-center gap-3">
                <NumberInput
                  id={ids.repeats}
                  value={form.repeats}
                  onChange={(repeats) => update({ repeats })}
                  invalid={parseIntIn(form.repeats, REPEATS_RANGE.min, REPEATS_RANGE.max) === null}
                />
                <span id={`${ids.repeats}-range`} className="text-[11px] text-subtle">
                  Batches per map × algorithm,{' '}
                  <span className="font-mono text-[11px] tabular-nums">
                    {REPEATS_RANGE.min}–{REPEATS_RANGE.max}
                  </span>
                </span>
              </div>
            </Field>
            <Field label="Fixed">
              <p className="pt-1.5 text-xs leading-5 text-muted tabular-nums">
                {FIXED.warmup_searches} warm-up searches · batch ≥ {FIXED.min_batch_ms} ms, ≤ {formatCount(FIXED.max_batch_iterations)} searches · cell{' '}
                {FIXED.cell_size_m} m · A* drive on every map
              </p>
            </Field>
          </fieldset>
        </form>

        <aside aria-label="Run" className="lg:sticky lg:top-6 lg:self-start">
          <div className="rounded-md border border-line bg-surface p-4">
            <SectionLabel>This run</SectionLabel>
            <dl className="mt-1.5">
              <Stat label="Maps">
                {formatCount(plan.maps)}
                <span className="text-muted">
                  {' '}
                  = {form.sizes.length} × {form.densities.length} × {parseIntIn(form.maps, MAPS_RANGE.min, MAPS_RANGE.max) ?? '?'}
                </span>
              </Stat>
              <Stat label="Planning rows">
                {formatCount(plan.planningRows)}
                <span className="text-muted">
                  {' '}
                  = <span className="font-sans">maps</span> × {form.algorithms.length}
                </span>
              </Stat>
            </dl>

            {plan.problems.length > 0 && (
              <ul className="mt-3 space-y-0.5 text-xs text-danger">
                {plan.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}

            {confirming && (
              <p role="alert" className="mt-3 text-xs leading-5 text-fg">
                {formatCount(plan.maps)} maps is a long run: it keeps one CPU core busy until it finishes, possibly for
                minutes. Click again to start, or reduce the maps.
              </p>
            )}

            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={start}
                disabled={!plan.config || running}
                className={`${PRIMARY_BUTTON} flex-1 ${confirming ? 'border-accent/60' : ''}`}
              >
                {runLabel}
              </button>
              {running && (
                <button type="button" onClick={() => handleRef.current?.cancel()} className={`${PRIMARY_BUTTON} bg-transparent`}>
                  Cancel
                </button>
              )}
              {confirming && !running && (
                <button type="button" onClick={() => setConfirming(false)} className={QUIET_BUTTON}>
                  Back
                </button>
              )}
            </div>

            <div aria-live="polite" className="empty:hidden">
              {run.status === 'running' && (
                <div className="mt-4 border-t border-line pt-3">
                  <ProgressBlock progress={run.progress} elapsedMs={run.elapsedMs} maps={run.maps} />
                </div>
              )}
              {run.status === 'cancelled' && (
                <p className="mt-4 border-t border-line pt-3 text-xs text-muted">
                  Cancelled after <span className="font-mono text-[11px] tabular-nums">{formatElapsed(run.elapsedMs)}</span>. Nothing was kept.
                </p>
              )}
              {run.status === 'error' && (
                <p role="alert" className="mt-4 border-t border-line pt-3 text-xs leading-5 break-words text-danger">
                  Run failed after <span className="font-mono text-[11px] tabular-nums">{formatElapsed(run.elapsedMs)}</span>: {run.message}
                </p>
              )}
              {run.status === 'done' && (
                <div className="mt-4 border-t border-line pt-3">
                  <div className="flex items-center gap-2">
                    <span className="size-1.5 rounded-full bg-accent" aria-hidden />
                    <SectionLabel>Finished</SectionLabel>
                  </div>
                  <p className="mt-1 font-mono text-[11px] break-all text-fg">{run.data.experiment.config.experiment_id}</p>
                  <div className="mt-1.5">
                    <ResultSummary data={run.data} elapsedMs={run.elapsedMs} />
                  </div>
                  <ul className="mt-2 -ml-2 flex flex-wrap" aria-label="Download run files">
                    {Object.entries(run.files).map(([name, content]) => (
                      <li key={name}>
                        <button
                          type="button"
                          onClick={() => downloadText(`${run.data.experiment.config.experiment_id}-${name}`, content, mimeTypeOf(name))}
                          className={FILE_BUTTON}
                        >
                          {name}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button type="button" onClick={onOpenAnalytics} className={`${PRIMARY_BUTTON} mt-3 w-full`}>
                    Open in Analytics
                  </button>
                </div>
              )}
            </div>
          </div>

          <p className="mt-3 text-xs leading-5 text-muted">
            Runs in a Web Worker on this device, so the page stays usable. Browser timers are coarser than Node's, so
            planning times are only comparable within one run. Dataset v1 in Analytics was produced with{' '}
            <code className="font-mono text-[11px] text-fg">npm run bench</code> in Node.
          </p>
        </aside>
      </div>
    </ViewPage>
  )
}
