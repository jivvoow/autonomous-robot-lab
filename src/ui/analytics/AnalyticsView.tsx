import '../koreanFont'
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

/** One metadata item; `data` is set in mono (ids, timestamps, versions, numbers), `before`/`after` are words in sans. */
interface Part {
  before?: string
  data?: string
  after?: string
  title?: string
}

function PartList({ parts, children }: { parts: Part[]; children?: ReactNode }) {
  return (
    // Items wrap as whole units, so a value like the seed never splits from its label.
    <p className="flex flex-wrap gap-x-2 text-[13px] leading-5 text-muted">
      {parts.map((part, i) => (
        <span key={i} title={part.title} className="whitespace-nowrap">
          {i > 0 && (
            <span className="mr-2 text-subtle" aria-hidden>
              ·
            </span>
          )}
          {part.before}
          {part.data && <span className="font-mono text-xs tabular-nums">{part.data}</span>}
          {part.after}
        </span>
      ))}
      {children}
    </p>
  )
}

/**
 * The dataset line shows what reading and reproducing a run needs (id, date, seed, timing repeats); the machine that
 * produced it sits behind Details. The git commit is not shown here; it stays in experiment.json and the docs.
 */
function Provenance({ data }: { data: ExperimentData }) {
  const [showDetails, setShowDetails] = useState(false)
  const { experiment } = data
  const env = experiment.environment
  const parts: Part[] = [
    { data: experiment.config.experiment_id },
    { data: formatTimestamp(experiment.started_at), title: `시작 ${experiment.started_at}, 종료 ${experiment.finished_at}` },
    { before: 'seed ', data: String(experiment.config.base_seed) },
    { data: String(experiment.config.timing_repeats), after: ' timing repeats' },
  ]
  const details: Part[] = []
  if (env.node_version) details.push({ before: 'Node ', data: env.node_version })
  if (env.os) details.push({ before: env.os })
  if (env.cpu) details.push({ before: env.cpu })
  if (env.user_agent) details.push({ before: describeUserAgent(env.user_agent), title: env.user_agent })
  if (!env.git_commit) details.push({ before: 'app ', data: env.app_version })
  const detailsId = `provenance-details-${data.source}`

  return (
    <>
      <PartList parts={parts}>
        {details.length > 0 && (
          <button
            type="button"
            aria-expanded={showDetails}
            aria-controls={detailsId}
            onClick={() => setShowDetails((v) => !v)}
            className={`rounded-sm whitespace-nowrap text-subtle underline decoration-line underline-offset-2 hover:text-fg hover:decoration-muted ${FOCUS}`}
          >
            {showDetails ? 'Details 숨기기' : 'Details'}
          </button>
        )}
      </PartList>
      {showDetails && (
        <div id={detailsId}>
          <PartList parts={details} />
        </div>
      )}
    </>
  )
}

function Counts({ summary, updating }: { summary: AnalyticsSummary; updating: boolean }) {
  const c = summary.counts
  const item = (value: number, label: string, tone = 'text-fg') => (
    <span>
      <span className={`${tone} font-mono text-xs tabular-nums`}>{formatCount(value)}</span> {label}
    </span>
  )
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
      {item(c.maps, 'maps')}
      {c.mapsFailed > 0 && item(c.mapsFailed, 'failed', 'text-danger')}
      {item(c.reachableMaps, 'reachable')}
      {item(c.planningRows, 'planning rows')}
      {item(c.planningErrors, c.planningErrors === 1 ? 'error' : 'errors', c.planningErrors > 0 ? 'text-danger' : 'text-fg')}
      <span>
        <span className="font-mono text-xs tabular-nums">
          <span className="text-fg">{formatCount(c.drivesArrived)}</span>/{formatCount(c.drives)}
        </span>{' '}
        A* drives arrived
      </span>
      {updating && (
        <span role="status" className="text-subtle">
          갱신 중…
        </span>
      )}
    </p>
  )
}

function Downloads({ data }: { data: ExperimentData }) {
  if (data.source === 'committed') {
    return (
      <ul className="flex flex-wrap items-center" aria-label="데이터셋 파일 다운로드">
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
    <ul className="flex flex-wrap items-center" aria-label="결과 파일 다운로드">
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
  return <p className="py-6 text-[13px] text-muted">{children}</p>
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
              '장애물이 많아질수록 출발점에서 목적지까지 길이 있는 지도가 얼마나 줄어드는지 보여 줍니다. 점은 비율, 세로선은 95% Wilson 신뢰구간, n은 조건별 지도 수입니다.',
          }}
          cells={summary.reachability}
          sizes={sizes}
          densities={densities}
        />

        {hasRatios ? (
          <RatioCharts
            frame={{
              title: 'Work relative to Dijkstra',
              caption: `같은 지도에서 각 알고리즘의 ${metric === 'nodesExpanded' ? '탐색 노드 수' : '계획 시간'}을 Dijkstra와 비교합니다. 점선(= Dijkstra)보다 아래면 ${metric === 'nodesExpanded' ? 'Dijkstra보다 적게 탐색했다는' : 'Dijkstra보다 빨랐다는'} 뜻입니다. 점은 지도별 비율의 중앙값, 세로선은 95% bootstrap CI이고 세로축은 로그 스케일입니다. "All"은 선택한 밀도 전체, "All sizes"는 선택한 격자 크기 전체를 합친 값입니다.`,
              controls: (
                <Segmented<Metric>
                  label="비율 지표"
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
            <h3 className="text-[15px] font-medium text-fg">Work relative to Dijkstra</h3>
            <Empty>비교할 데이터가 없습니다. Dijkstra 외 알고리즘을 하나 이상 고르고, 길이 있는 지도가 포함된 조건을 선택하세요.</Empty>
          </section>
        )}

        {hasQuality ? (
          <QualityChart
            frame={{
              title: 'Path quality',
              caption:
                '최단 경로보다 긴 경로가 나온 비율과, 최단 경로보다 몇 % 길었는지(optimality gap)를 보여 줍니다. 길이 있는 지도만 쓰며, 최단 경로 기준인 Dijkstra는 표시하지 않습니다.',
            }}
            cells={summary.quality.filter((c) => c.gridSize === null || sizes.includes(c.gridSize))}
            algorithmKeys={compared}
          />
        ) : (
          <section className="border-t border-line pt-5 pb-8 first:border-t-0">
            <h3 className="text-[15px] font-medium text-fg">Path quality</h3>
            <Empty>비교할 데이터가 없습니다. Dijkstra 외 알고리즘과, 길이 있는 지도가 포함된 조건을 선택하세요.</Empty>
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
            label="데이터 소스"
            value={activeSource}
            onChange={setSource}
            options={[
              { value: 'committed', label: 'Dataset v1' },
              {
                value: 'browser',
                label: 'Browser run',
                disabled: !browserRun,
                title: browserRun ? undefined : 'Experiments에서 먼저 실험을 실행하세요',
              },
            ]}
          />
          {data && <Downloads data={data} />}
        </div>

        <div className="mt-3 space-y-1">
          {data ? (
            <Provenance data={data} />
          ) : committed.status === 'error' ? (
            <div role="alert" className="flex flex-wrap items-center gap-x-3 text-[13px] text-danger">
              <span>Dataset v1을 불러오지 못했습니다: {committed.message}</span>
              <button
                type="button"
                onClick={() => {
                  setCommitted({ status: 'loading' })
                  setAttempt((n) => n + 1)
                }}
                className={QUIET_BUTTON}
              >
                다시 시도
              </button>
            </div>
          ) : (
            <p className="text-[13px] text-muted" role="status">
              Dataset v1을 불러오는 중…
            </p>
          )}
        </div>

        {data && shownData !== data && (
          <p role="status" className="mt-1 text-[13px] text-muted">
            요약 계산 중…
          </p>
        )}
        {shownData && (
          <div className={shownData !== data ? 'opacity-60' : undefined}>
            <Dashboard key={`${shownData.source}:${shownData.experiment.config.experiment_id}:${shownData.experiment.started_at}`} data={shownData} />
          </div>
        )}

        <div className="mt-2 border-t border-line pt-4">
          <p className="max-w-3xl text-[13px] leading-6 text-muted">
          계획 시간은 한 기기에서 한 번 실행해 잰 값이라 같은 데이터셋 안에서 알고리즘끼리만 비교하세요. 노드 수와
          경로 비용은 같은 seed면 언제나 같습니다. 전체 분석 보고서:{' '}
          <a href={RESULTS_DOC_URL} target="_blank" rel="noreferrer" className={`rounded-sm font-mono text-xs text-fg underline decoration-line underline-offset-2 hover:decoration-muted ${FOCUS}`}>
            BENCHMARK_RESULTS.md
          </a>
          .
          </p>
        </div>
      </div>
    </ViewPage>
  )
}
