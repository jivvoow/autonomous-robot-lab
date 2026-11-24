import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AnalyticsFilter, AnalyticsSummary, ExperimentData } from '../../benchmark/analytics'
import { summarize } from '../../benchmark/aggregate'
import { COMMITTED_DATASET_FILES, loadCommittedDataset } from '../../benchmark/datasetLoader'
import { algorithmStyle, compareAlgorithmKeys, formatCount, formatDensity, formatGrid } from '../algorithms'
import { Chip, FILE_BUTTON, FOCUS, LABEL, PAGE_COLUMN, QUIET_BUTTON, Segmented, ViewPage } from '../controls'
import { downloadText } from '../download'
import { mimeTypeOf, runFiles } from '../runFiles'
import { QualityChart, RatioCharts, ReachabilityChart, type Metric } from './charts'

export interface AnalyticsViewProps {
  /** Latest experiment run in this browser session, if any. */
  browserRun: ExperimentData | null
}

const RESULTS_DOC_URL = 'https://github.com/jivvoow/autonomous-robot-lab/blob/main/docs/BENCHMARK_RESULTS.md'
const BASELINE = 'dijkstra'

type Source = 'committed' | 'browser'

type LoadState = { status: 'loading' } | { status: 'ready'; data: ExperimentData } | { status: 'error'; message: string }

/** "2026-11-24T09:03:06.246Z" → "2026-11-24 09:03 UTC". */
function formatTimestamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

/** Shortest useful browser label from a user agent, e.g. "Chrome 142 · Windows". The full string stays in the title. */
function describeUserAgent(ua: string): string {
  const browser = /(Edg|Firefox|Chrome|Version)\/(\d+)/.exec(ua)
  const name = browser ? (browser[1] === 'Edg' ? 'Edge' : browser[1] === 'Version' ? 'Safari' : browser[1]) : 'Browser'
  const os = /Windows|Mac OS X|Android|iPhone|iPad|Linux/.exec(ua)?.[0].replace('Mac OS X', 'macOS') ?? null
  return [browser ? `${name} ${browser[2]}` : name, os].filter(Boolean).join(' · ')
}

function Provenance({ data }: { data: ExperimentData }) {
  const { experiment } = data
  const env = experiment.environment
  // `data` is set in mono (ids, timestamps, versions, hashes, numbers); `before`/`after` are words in sans.
  const parts: { before?: string; data?: string; after?: string; title?: string }[] = [
    { data: experiment.config.experiment_id },
    { data: formatTimestamp(experiment.started_at), title: `started ${experiment.started_at}, finished ${experiment.finished_at}` },
  ]
  if (env.node_version) parts.push({ before: 'Node ', data: env.node_version })
  if (env.os) parts.push({ before: env.os })
  if (env.cpu) parts.push({ before: env.cpu })
  if (env.user_agent) parts.push({ before: describeUserAgent(env.user_agent), title: env.user_agent })
  if (env.git_commit) parts.push({ before: 'commit ', data: env.git_commit.slice(0, 7), after: env.git_dirty ? ' (dirty)' : undefined, title: env.git_commit })
  else parts.push({ before: 'app ', data: env.app_version })
  parts.push({ before: 'seed ', data: String(experiment.config.base_seed) })
  parts.push({ data: String(experiment.config.timing_repeats), after: ' timing repeats' })
  return (
    // Items wrap as whole units, so a value like the seed never splits from its label.
    <p className="flex flex-wrap gap-x-2 text-xs leading-5 text-muted">
      {parts.map((part, i) => (
        <span key={i} title={part.title} className="whitespace-nowrap">
          {i > 0 && (
            <span className="mr-2 text-subtle" aria-hidden>
              ·
            </span>
          )}
          {part.before}
          {part.data && <span className="font-mono text-[11px] tabular-nums">{part.data}</span>}
          {part.after}
        </span>
      ))}
    </p>
  )
}

function Counts({ summary, updating }: { summary: AnalyticsSummary; updating: boolean }) {
  const c = summary.counts
  const item = (value: number, label: string, tone = 'text-fg') => (
    <span>
      <span className={`${tone} font-mono text-[11px] tabular-nums`}>{formatCount(value)}</span> {label}
    </span>
  )
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {item(c.maps, 'maps')}
      {c.mapsFailed > 0 && item(c.mapsFailed, 'failed', 'text-danger')}
      {item(c.reachableMaps, 'reachable')}
      {item(c.planningRows, 'planning rows')}
      {item(c.planningErrors, c.planningErrors === 1 ? 'error' : 'errors', c.planningErrors > 0 ? 'text-danger' : 'text-fg')}
      <span>
        <span className="font-mono text-[11px] tabular-nums">
          <span className="text-fg">{formatCount(c.drivesArrived)}</span>/{formatCount(c.drives)}
        </span>{' '}
        A* drives arrived
      </span>
      {updating && (
        <span role="status" className="text-subtle">
          Updating…
        </span>
      )}
    </p>
  )
}

function Downloads({ data }: { data: ExperimentData }) {
  if (data.source === 'committed') {
    return (
      <ul className="flex flex-wrap items-center" aria-label="Download dataset files">
        {Object.entries(COMMITTED_DATASET_FILES).map(([name, url]) => (
          <li key={name}>
            <a href={url} download={name} className={FILE_BUTTON}>
              {name}
            </a>
          </li>
        ))}
      </ul>
    )
  }
  const files = runFiles(data)
  if (!files) return null
  const id = data.experiment.config.experiment_id
  return (
    <ul className="flex flex-wrap items-center" aria-label="Download run files">
      {Object.entries(files).map(([name, content]) => (
        <li key={name}>
          <button type="button" onClick={() => downloadText(`${id}-${name}`, content, mimeTypeOf(name))} className={FILE_BUTTON}>
            {name}
          </button>
        </li>
      ))}
    </ul>
  )
}

interface Exclusions {
  sizes: ReadonlySet<number>
  densities: ReadonlySet<number>
  algorithms: ReadonlySet<string>
}

const NO_EXCLUSIONS: Exclusions = { sizes: new Set(), densities: new Set(), algorithms: new Set() }

function toggled<T>(set: ReadonlySet<T>, value: T, include: boolean): ReadonlySet<T> {
  const next = new Set(set)
  if (include) next.delete(value)
  else next.add(value)
  return next
}

/** Chips for one filter dimension; the last selected chip can't be turned off (an empty filter would mean "all"). */
function FilterGroup<T extends number | string>({
  label,
  values,
  excluded,
  format,
  onToggle,
}: {
  label: string
  values: readonly T[]
  excluded: ReadonlySet<T>
  format: (value: T) => ReactNode
  onToggle: (value: T, include: boolean) => void
}) {
  const selectedCount = values.filter((v) => !excluded.has(v)).length
  return (
    <fieldset className="flex min-w-0 flex-wrap items-center gap-1">
      <legend className={`${LABEL} float-left mr-1.5 w-full pb-1 text-muted sm:w-auto sm:pb-0`}>{label}</legend>
      {values.map((value) => {
        const checked = !excluded.has(value)
        return (
          <Chip key={value} dense checked={checked} disabled={checked && selectedCount === 1} onChange={(include) => onToggle(value, include)}>
            {format(value)}
          </Chip>
        )
      })}
    </fieldset>
  )
}

function AlgorithmChipLabel({ algorithmKey }: { algorithmKey: string }) {
  const style = algorithmStyle(algorithmKey)
  return (
    <>
      <span aria-hidden className={`h-0.5 w-3 ${style.swatch}`} />
      <span className="font-sans">{style.label}</span>
    </>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-xs text-muted">{children}</p>
}

/** Filters, counts and the three charts for one dataset. Keyed by dataset so filters reset on a source change. */
function Dashboard({ data }: { data: ExperimentData }) {
  const [excluded, setExcluded] = useState<Exclusions>(NO_EXCLUSIONS)
  const [metric, setMetric] = useState<Metric>('nodesExpanded')
  // summarize() runs bootstraps on the main thread; deferring it lets a chip toggle paint first.
  const appliedExclusions = useDeferredValue(excluded)
  const updating = appliedExclusions !== excluded

  // `available` does not depend on the filter, so the unfiltered call gives the chip values.
  const unfiltered = useMemo(() => summarize(data, { gridSizes: [], densities: [], algorithmKeys: [] }), [data])
  const available = unfiltered.available
  const sizes = available.gridSizes.filter((v) => !appliedExclusions.sizes.has(v))
  const densities = available.densities.filter((v) => !appliedExclusions.densities.has(v))
  const algorithms = available.algorithmKeys.filter((v) => !appliedExclusions.algorithms.has(v)).sort(compareAlgorithmKeys)
  const allAlgorithms = available.algorithmKeys.slice().sort(compareAlgorithmKeys)

  const summary = useMemo(() => {
    if (appliedExclusions.sizes.size === 0 && appliedExclusions.densities.size === 0 && appliedExclusions.algorithms.size === 0) return unfiltered
    const { gridSizes, densities: allDensities, algorithmKeys } = unfiltered.available
    const filter: AnalyticsFilter = {
      gridSizes: gridSizes.filter((v) => !appliedExclusions.sizes.has(v)),
      densities: allDensities.filter((v) => !appliedExclusions.densities.has(v)),
      algorithmKeys: algorithmKeys.filter((v) => !appliedExclusions.algorithms.has(v)),
    }
    return summarize(data, filter)
  }, [data, unfiltered, appliedExclusions])

  const compared = algorithms.filter((k) => k !== BASELINE)
  const hasRatios = summary.ratios.some((c) => compared.includes(c.algorithmKey) && c.gridSize !== null && c.nodesExpanded.median !== null)
  const hasQuality = summary.quality.some((c) => compared.includes(c.algorithmKey) && c.gridSize === null && c.n > 0)

  return (
    <>
      <Counts summary={summary} updating={updating} />

      {/* One compact row from 1280 px; it sticks under the top bar, so its height is taken from every chart. */}
      <div className="z-[1] mt-3 space-y-2 border-b border-line bg-base/95 py-2 backdrop-blur-sm lg:sticky lg:top-0 lg:flex lg:flex-wrap lg:items-center lg:gap-x-4 lg:gap-y-1.5 lg:space-y-0">
        <FilterGroup
          label="Grid"
          values={available.gridSizes}
          excluded={excluded.sizes}
          format={formatGrid}
          onToggle={(v, on) => setExcluded((e) => ({ ...e, sizes: toggled(e.sizes, v, on) }))}
        />
        <FilterGroup
          label="Density"
          values={available.densities}
          excluded={excluded.densities}
          format={formatDensity}
          onToggle={(v, on) => setExcluded((e) => ({ ...e, densities: toggled(e.densities, v, on) }))}
        />
        <FilterGroup
          label="Algorithm"
          values={allAlgorithms}
          excluded={excluded.algorithms}
          format={(key) => <AlgorithmChipLabel algorithmKey={key} />}
          onToggle={(v, on) => setExcluded((e) => ({ ...e, algorithms: toggled(e.algorithms, v, on) }))}
        />
      </div>

      <div className={`transition-opacity duration-150 motion-reduce:transition-none ${updating ? 'opacity-60' : ''}`}>
        <ReachabilityChart
          frame={{
            title: 'Reachability by obstacle density',
            caption:
              'Share of generated maps whose random start and goal are connected, from the Dijkstra reference search. Points: rate; whiskers: 95% Wilson interval; n: maps per point.',
          }}
          cells={summary.reachability}
          sizes={sizes}
          densities={densities}
        />

        {hasRatios ? (
          <RatioCharts
            frame={{
              title: 'Work relative to Dijkstra',
              caption: `Per reachable map, ${metric === 'nodesExpanded' ? 'nodes expanded' : 'median planning time'} of the algorithm ÷ Dijkstra on the same map; points are the median of those per-map ratios, whiskers a 95% bootstrap CI. Below the dashed line = less work than Dijkstra. Log scale; "All" pools the selected densities, "All sizes" the selected grid sizes.`,
              controls: (
                <Segmented<Metric>
                  label="Ratio metric"
                  value={metric}
                  onChange={setMetric}
                  options={[
                    { value: 'nodesExpanded', label: 'Nodes expanded' },
                    { value: 'planningTimeMs', label: 'Planning time' },
                  ]}
                />
              ),
            }}
            cells={summary.ratios}
            sizes={sizes}
            densities={densities}
            algorithmKeys={compared}
            metric={metric}
          />
        ) : (
          <section className="border-t border-line pt-5 pb-8 first:border-t-0">
            <h3 className="text-sm font-medium text-fg">Work relative to Dijkstra</h3>
            <Empty>No paired ratios for this selection: select at least one algorithm other than Dijkstra, and a condition with reachable maps.</Empty>
          </section>
        )}

        {hasQuality ? (
          <QualityChart
            frame={{
              title: 'Path quality',
              caption:
                'On reachable maps of the selected sizes and densities: share of paths whose cost exceeds the Dijkstra optimum by more than 1e-9, and the optimality gap (cost − optimum) ÷ optimum. Dijkstra is the reference and is not shown.',
            }}
            cells={summary.quality.filter((c) => c.gridSize === null || sizes.includes(c.gridSize))}
            algorithmKeys={compared}
          />
        ) : (
          <section className="border-t border-line pt-5 pb-8 first:border-t-0">
            <h3 className="text-sm font-medium text-fg">Path quality</h3>
            <Empty>No reachable maps with a non-Dijkstra algorithm in this selection.</Empty>
          </section>
        )}
      </div>
    </>
  )
}

/**
 * Charts of one benchmark dataset: the committed v1 dataset (fetched on first mount) or the latest
 * browser run. Everything shown is computed from the selected ExperimentData by `summarize`.
 */
export function AnalyticsView({ browserRun }: AnalyticsViewProps) {
  const [committed, setCommitted] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [source, setSource] = useState<Source>(browserRun ? 'browser' : 'committed')
  const [shownRun, setShownRun] = useState(browserRun)

  // A newly finished browser run is what the user came to see: switch to it.
  if (browserRun !== shownRun) {
    setShownRun(browserRun)
    if (browserRun) setSource('browser')
  }

  useEffect(() => {
    const controller = new AbortController()
    loadCommittedDataset(controller.signal).then(
      (data) => setCommitted({ status: 'ready', data }),
      (error: unknown) => {
        if (controller.signal.aborted) return
        setCommitted({ status: 'error', message: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => controller.abort()
  }, [attempt])

  const activeSource: Source = source === 'browser' && browserRun ? 'browser' : 'committed'
  const data = activeSource === 'browser' ? browserRun : committed.status === 'ready' ? committed.data : null
  // The first summary of a dataset takes up to a second; show the provenance and a status line while it computes.
  const shownData = useDeferredValue(data, null)

  return (
    <ViewPage label="Analytics">
      <div className={`${PAGE_COLUMN} pt-5 pb-16 sm:pt-6`}>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <Segmented<Source>
            label="Data source"
            value={activeSource}
            onChange={setSource}
            options={[
              { value: 'committed', label: 'Dataset v1' },
              {
                value: 'browser',
                label: 'Browser run',
                disabled: !browserRun,
                title: browserRun ? undefined : 'Run an experiment in the Experiments view first',
              },
            ]}
          />
          {data && <Downloads data={data} />}
        </div>

        <div className="mt-3 space-y-1">
          {data ? (
            <Provenance data={data} />
          ) : committed.status === 'error' ? (
            <div role="alert" className="flex flex-wrap items-center gap-x-3 text-xs text-danger">
              <span>Could not load the committed dataset: {committed.message}</span>
              <button
                type="button"
                onClick={() => {
                  setCommitted({ status: 'loading' })
                  setAttempt((n) => n + 1)
                }}
                className={QUIET_BUTTON}
              >
                Retry
              </button>
            </div>
          ) : (
            <p className="text-xs text-muted" role="status">
              Loading the committed dataset…
            </p>
          )}
        </div>

        {data && shownData !== data && (
          <p role="status" className="mt-1 text-xs text-muted">
            Computing summary…
          </p>
        )}
        {shownData && (
          <div className={shownData !== data ? 'opacity-60' : undefined}>
            <Dashboard key={`${shownData.source}:${shownData.experiment.config.experiment_id}:${shownData.experiment.started_at}`} data={shownData} />
          </div>
        )}

        <div className="mt-2 border-t border-line pt-4">
          <p className="max-w-3xl text-xs leading-5 text-muted">
          Planning times are relative: they come from one device in one run, so compare algorithms within a dataset, not
          across machines or runs. Node counts and path costs are deterministic. Full analysis with all checks:{' '}
          <a href={RESULTS_DOC_URL} target="_blank" rel="noreferrer" className={`rounded-sm font-mono text-[11px] text-fg underline decoration-line underline-offset-2 hover:decoration-muted ${FOCUS}`}>
            BENCHMARK_RESULTS.md
          </a>
          .
          </p>
        </div>
      </div>
    </ViewPage>
  )
}
