import { useEffect, useId, useState, type ReactNode } from 'react'
import type { MedianWithCi, QualityCell, RatioCell, ReachabilityCell } from '../../benchmark/analytics'
import {
  algorithmStyle,
  formatCount,
  formatDensity,
  formatGrid,
  formatPercent,
  sizeStyle,
  type MarkerShape,
  type SeriesStyle,
} from '../algorithms'
import { FOCUS, QUIET_BUTTON } from '../controls'

/*
 * Hand-written SVG charts for the Analytics view. Every mark is computed from the summary values;
 * the SVG is rendered at the container's measured pixel width so text keeps its real size on phones.
 */

const FALLBACK_WIDTH = 640
const TICK_TEXT = 'fill-muted font-mono text-[11px] tabular-nums'
/** Sample-size line under each category: same size as the tick label, one step quieter in colour. */
const N_TEXT = 'fill-subtle font-mono text-[11px] tabular-nums'
/** Words inside the SVG (category names, the reference line) are sans like the rest of the UI. */
const AXIS_TEXT = 'fill-muted font-sans text-[11px]'
const MARKER_SIZE = 3.5
const CAP = 3
/** Extra gap before the pooled "All" column in the ratio chart, in bands. */
const ALL_GAP = 0.35
/** Log-scale padding on each side, in decades. */
const LOG_PAD = 0.06

type Metric = 'nodesExpanded' | 'planningTimeMs'

/** Measures an element's content width; ignores 0 (the view is `hidden`). */
function useWidth(): [(el: HTMLElement | null) => void, number] {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState(FALLBACK_WIDTH)
  useEffect(() => {
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width)
      if (next > 0) setWidth(next)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, width]
}

function Marker({ shape, x, y, style }: { shape: MarkerShape; x: number; y: number; style: SeriesStyle }) {
  const s = MARKER_SIZE
  const className = `${style.fill} stroke-base`
  switch (shape) {
    case 'circle':
      return <circle cx={x} cy={y} r={s} className={className} strokeWidth={1} />
    case 'square':
      return <rect x={x - s} y={y - s} width={s * 2} height={s * 2} className={className} strokeWidth={1} />
    case 'diamond': {
      const d = s * 1.35
      return <path d={`M${x} ${y - d}L${x + d} ${y}L${x} ${y + d}L${x - d} ${y}Z`} className={className} strokeWidth={1} />
    }
    case 'triangle': {
      const d = s * 1.3
      return <path d={`M${x} ${y - d}L${x + d} ${y + d * 0.8}L${x - d} ${y + d * 0.8}Z`} className={className} strokeWidth={1} />
    }
  }
}

/** Vertical CI whisker with caps. */
function Whisker({ x, y1, y2, style }: { x: number; y1: number; y2: number; style: SeriesStyle }) {
  return (
    <g className={style.stroke} strokeWidth={1}>
      <line x1={x} x2={x} y1={y1} y2={y2} />
      <line x1={x - CAP} x2={x + CAP} y1={y1} y2={y1} />
      <line x1={x - CAP} x2={x + CAP} y1={y2} y2={y2} />
    </g>
  )
}

function Legend({ items }: { items: readonly SeriesStyle[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5 text-xs text-muted">
          <svg viewBox="-6 -6 12 12" className="size-3" aria-hidden>
            <Marker shape={item.marker} x={0} y={0} style={item} />
          </svg>
          {item.label}
        </li>
      ))}
    </ul>
  )
}

interface FrameText {
  title: string
  caption: ReactNode
  controls?: ReactNode
}

/** Titled chart section with a caption and a toggleable data table (the accessible equivalent of the chart). */
function ChartFrame({
  title,
  caption,
  controls,
  legend,
  table,
  children,
}: {
  title: string
  caption: ReactNode
  controls?: ReactNode
  legend?: ReactNode
  table: ReactNode
  children: ReactNode
}) {
  const [showTable, setShowTable] = useState(false)
  const tableId = useId()
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="border-t border-line pt-5 pb-8 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 id={headingId} className="text-sm font-medium text-fg">
          {title}
        </h3>
        {controls}
      </div>
      <p className="mt-1 max-w-3xl text-xs leading-5 text-muted">{caption}</p>
      {legend && <div className="mt-3">{legend}</div>}
      <div className="mt-3">{children}</div>
      <button
        type="button"
        aria-expanded={showTable}
        aria-controls={tableId}
        onClick={() => setShowTable((v) => !v)}
        className={`${QUIET_BUTTON} mt-1 -ml-2`}
      >
        {showTable ? 'Hide table' : 'Show table'}
      </button>
      {/* Long tables (the ratio table has ~100 rows) scroll inside a box that fits a 720 px screen with the filter bar. */}
      <div
        id={tableId}
        hidden={!showTable}
        tabIndex={showTable ? 0 : undefined}
        aria-label={`${title} data`}
        className={`mt-2 max-h-[min(26rem,55vh)] max-w-4xl overflow-auto rounded-sm border border-line ${FOCUS}`}
      >
        {table}
      </div>
    </section>
  )
}

const TH = 'sticky top-0 bg-surface px-2 py-1.5 text-left text-xs font-medium text-muted shadow-[inset_0_-1px_0_var(--color-line)]'
const TD = 'px-2 py-1 font-mono text-xs text-fg tabular-nums whitespace-nowrap'

function DataTable({ head, rows }: { head: readonly string[]; rows: readonly (readonly ReactNode[])[] }) {
  return (
    <table className="min-w-full border-collapse">
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={h} scope="col" className={`${TH} ${i > 0 ? 'text-right' : ''}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, r) => (
          <tr key={r} className="border-b border-line/60 last:border-b-0">
            {row.map((cell, i) => (
              <td key={i} className={`${TD} ${i > 0 ? 'text-right' : ''}`}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function rangeText(values: readonly number[]): string {
  if (values.length === 0) return '0'
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  return lo === hi ? formatCount(lo) : `${formatCount(lo)}–${formatCount(hi)}`
}

/** Horizontal offsets so series at the same category don't overlap. */
function dodge(index: number, count: number, band: number): number {
  const step = Math.min(10, (band * 0.7) / Math.max(1, count))
  return (index - (count - 1) / 2) * step
}

/* ------------------------------------------------------------------ 1. Reachability */

const REACH_HEIGHT = 230
const REACH_MARGIN = { top: 10, right: 10, bottom: 40, left: 42 }
const PERCENT_TICKS = [0, 0.25, 0.5, 0.75, 1]

export function ReachabilityChart({
  frame,
  cells,
  sizes,
  densities,
}: {
  cells: readonly ReachabilityCell[]
  sizes: readonly number[]
  densities: readonly number[]
  frame: FrameText
}) {
  const [ref, width] = useWidth()
  const m = REACH_MARGIN
  const plotW = Math.max(40, width - m.left - m.right)
  const plotH = REACH_HEIGHT - m.top - m.bottom
  const band = plotW / Math.max(1, densities.length)
  const xAt = (i: number) => m.left + band * (i + 0.5)
  const yAt = (rate: number) => m.top + plotH * (1 - rate)
  const find = (size: number, density: number) => cells.find((c) => c.gridSize === size && c.density === density)
  const styles = sizes.map((size, i) => sizeStyle(i, size))

  const rates = cells.filter((c) => sizes.includes(c.gridSize) && densities.includes(c.density) && c.rate !== null)
  const lowest = rates.reduce<ReachabilityCell | null>((low, c) => (low === null || (c.rate ?? 1) < (low.rate ?? 1) ? c : low), null)
  const label =
    `Reachability rate by obstacle density for ${sizes.map(formatGrid).join(', ')} maps, 0 to 100 percent.` +
    (lowest ? ` Lowest: ${formatPercent(lowest.rate)} at ${formatDensity(lowest.density)} density on ${formatGrid(lowest.gridSize)}.` : '')

  const rows = sizes.flatMap((size) =>
    densities.map((density) => {
      const c = find(size, density)
      return [
        `${formatGrid(size)} · ${formatDensity(density)}`,
        c ? `${c.reachable}/${c.total}` : '—',
        formatPercent(c?.rate ?? null),
        c && c.wilsonLow !== null && c.wilsonHigh !== null ? `${formatPercent(c.wilsonLow)} – ${formatPercent(c.wilsonHigh)}` : '—',
      ]
    }),
  )

  return (
    <ChartFrame {...frame} legend={<Legend items={styles} />} table={<DataTable head={['Grid · density', 'Reachable', 'Rate', '95% Wilson']} rows={rows} />}>
      <div ref={ref}>
        <svg width={width} height={REACH_HEIGHT} viewBox={`0 0 ${width} ${REACH_HEIGHT}`} role="img" aria-label={label} className="block overflow-visible">
          <title>{label}</title>
          {PERCENT_TICKS.map((t) => (
            <g key={t}>
              <line x1={m.left} x2={m.left + plotW} y1={yAt(t)} y2={yAt(t)} className="stroke-line" strokeWidth={1} />
              <text x={m.left - 6} y={yAt(t)} dy="0.32em" textAnchor="end" className={TICK_TEXT}>
                {t * 100}%
              </text>
            </g>
          ))}
          {densities.map((density, i) => {
            const totals = sizes.map((s) => find(s, density)?.total).filter((n): n is number => n !== undefined)
            return (
              <g key={density}>
                <text x={xAt(i)} y={m.top + plotH + 16} textAnchor="middle" className={TICK_TEXT}>
                  {formatDensity(density)}
                </text>
                <text x={xAt(i)} y={m.top + plotH + 30} textAnchor="middle" className={N_TEXT}>
                  n {rangeText(totals)}
                </text>
              </g>
            )
          })}
          {sizes.map((size, si) => {
            const style = styles[si]
            const offset = dodge(si, sizes.length, band)
            const points = densities
              .map((density, i) => ({ i, cell: find(size, density) }))
              .filter((p): p is { i: number; cell: ReachabilityCell } => p.cell !== undefined && p.cell.rate !== null)
            const d = points.map((p, k) => `${k === 0 ? 'M' : 'L'}${xAt(p.i) + offset} ${yAt(p.cell.rate ?? 0)}`).join('')
            return (
              <g key={size}>
                {points.length > 1 && <path d={d} fill="none" className={style.stroke} strokeWidth={1.25} />}
                {points.map(({ i, cell }) => (
                  <g key={i}>
                    {cell.wilsonLow !== null && cell.wilsonHigh !== null && (
                      <Whisker x={xAt(i) + offset} y1={yAt(cell.wilsonHigh)} y2={yAt(cell.wilsonLow)} style={style} />
                    )}
                    <Marker shape={style.marker} x={xAt(i) + offset} y={yAt(cell.rate ?? 0)} style={style} />
                  </g>
                ))}
              </g>
            )
          })}
        </svg>
      </div>
    </ChartFrame>
  )
}

/* ------------------------------------------------------------------ 2. Work relative to Dijkstra */

const RATIO_HEIGHT = 230
const RATIO_MARGIN = { top: 10, right: 8, bottom: 40, left: 42 }

function metricOf(cell: RatioCell, metric: Metric): MedianWithCi {
  return metric === 'nodesExpanded' ? cell.nodesExpanded : cell.planningTimeMs
}

/** 1-2-5 ticks inside [lo, hi] (log10 values); falls back to finer ticks on a narrow range. */
function logTicks(lo: number, hi: number): number[] {
  const steps = (multipliers: number[]) => {
    const ticks: number[] = []
    for (let k = Math.floor(lo); k <= Math.ceil(hi); k++) {
      for (const mul of multipliers) {
        const v = mul * 10 ** k
        const lv = Math.log10(v)
        if (lv >= lo - 1e-9 && lv <= hi + 1e-9) ticks.push(v)
      }
    }
    return ticks
  }
  const coarse = steps([1, 2, 5])
  if (coarse.length > 7) return steps([1])
  if (coarse.length < 3) return steps([1, 2, 3, 4, 5, 6, 7, 8, 9])
  return coarse
}

function formatRatio(value: number | null): string {
  if (value === null) return '—'
  return value >= 10 ? value.toFixed(1) : value >= 0.1 ? value.toFixed(3) : value.toPrecision(2)
}

function formatTick(value: number): string {
  return String(Number(value.toPrecision(2)))
}

/** Shared log domain over every visible median and CI bound, always including the reference 1. */
function ratioDomain(cells: readonly RatioCell[], metric: Metric): [number, number] {
  const values = [1]
  for (const cell of cells) {
    const v = metricOf(cell, metric)
    for (const x of [v.median, v.ciLow, v.ciHigh]) if (x !== null && x > 0) values.push(x)
  }
  return [Math.log10(Math.min(...values)) - LOG_PAD, Math.log10(Math.max(...values)) + LOG_PAD]
}

function RatioPanel({
  size,
  cells,
  densities,
  algorithmKeys,
  metric,
  domain,
}: {
  /** null = all selected sizes pooled. */
  size: number | null
  cells: readonly RatioCell[]
  densities: readonly number[]
  algorithmKeys: readonly string[]
  metric: Metric
  domain: [number, number]
}) {
  const [ref, width] = useWidth()
  const m = RATIO_MARGIN
  const plotW = Math.max(40, width - m.left - m.right)
  const plotH = RATIO_HEIGHT - m.top - m.bottom
  const categories: (number | null)[] = [...densities, null]
  const band = plotW / (categories.length + ALL_GAP)
  const xAt = (i: number) => m.left + band * (i + 0.5 + (categories[i] === null ? ALL_GAP : 0))
  const [lo, hi] = domain
  const yAt = (v: number) => m.top + plotH * (1 - (Math.log10(v) - lo) / (hi - lo))
  const find = (key: string, density: number | null) =>
    cells.find((c) => c.algorithmKey === key && c.gridSize === size && c.density === density)
  const metricName = metric === 'nodesExpanded' ? 'nodes expanded' : 'planning time'

  const pooled = algorithmKeys
    .map((key) => ({ key, v: find(key, null) }))
    .filter((p) => p.v && metricOf(p.v, metric).median !== null)
    .map((p) => `${algorithmStyle(p.key).label} ${formatRatio(metricOf(p.v as RatioCell, metric).median)}`)
  const title = size === null ? 'All sizes' : formatGrid(size)
  const label = `${title}: median ${metricName} relative to Dijkstra by obstacle density, log scale. All densities: ${pooled.join(', ') || 'no data'}.`
  const dividerX = m.left + band * (densities.length + ALL_GAP / 2)

  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 text-xs font-medium text-muted tabular-nums">{title}</figcaption>
      <div ref={ref}>
        <svg width={width} height={RATIO_HEIGHT} viewBox={`0 0 ${width} ${RATIO_HEIGHT}`} role="img" aria-label={label} className="block overflow-visible">
          <title>{label}</title>
          {logTicks(lo, hi).map((t) => (
            <g key={t}>
              <line x1={m.left} x2={m.left + plotW} y1={yAt(t)} y2={yAt(t)} className="stroke-line" strokeWidth={1} />
              <text x={m.left - 6} y={yAt(t)} dy="0.32em" textAnchor="end" className={TICK_TEXT}>
                {formatTick(t)}
              </text>
            </g>
          ))}
          <line x1={m.left} x2={m.left + plotW} y1={yAt(1)} y2={yAt(1)} className="stroke-muted" strokeWidth={1} strokeDasharray="4 3" />
          <text x={m.left + 4} y={yAt(1) - 4} className={AXIS_TEXT}>
            = Dijkstra
          </text>
          <line x1={dividerX} x2={dividerX} y1={m.top} y2={m.top + plotH} className="stroke-line" strokeWidth={1} />
          {categories.map((density, i) => {
            const ns = algorithmKeys.map((key) => find(key, density)).filter((c): c is RatioCell => c !== undefined).map((c) => metricOf(c, metric).n)
            return (
              <g key={density ?? 'all'}>
                <text x={xAt(i)} y={m.top + plotH + 16} textAnchor="middle" className={density === null ? `${AXIS_TEXT} fill-fg font-medium` : TICK_TEXT}>
                  {density === null ? 'All' : formatDensity(density)}
                </text>
                <text x={xAt(i)} y={m.top + plotH + 30} textAnchor="middle" className={N_TEXT}>
                  n {rangeText(ns)}
                </text>
              </g>
            )
          })}
          {algorithmKeys.map((key, ai) => {
            const style = algorithmStyle(key)
            const offset = dodge(ai, algorithmKeys.length, band)
            const points = categories
              .map((density, i) => ({ i, density, v: find(key, density) }))
              .filter((p) => p.v !== undefined && metricOf(p.v, metric).median !== null)
              .map((p) => ({ ...p, v: metricOf(p.v as RatioCell, metric) }))
            const line = points
              .filter((p) => p.density !== null)
              .map((p, k) => `${k === 0 ? 'M' : 'L'}${xAt(p.i) + offset} ${yAt(p.v.median as number)}`)
              .join('')
            return (
              <g key={key}>
                {line.includes('L') && <path d={line} fill="none" className={style.stroke} strokeWidth={1.25} />}
                {points.map((p) => (
                  <g key={p.i}>
                    {p.v.ciLow !== null && p.v.ciHigh !== null && p.v.ciLow > 0 && (
                      <Whisker x={xAt(p.i) + offset} y1={yAt(p.v.ciHigh)} y2={yAt(p.v.ciLow)} style={style} />
                    )}
                    <Marker shape={style.marker} x={xAt(p.i) + offset} y={yAt(p.v.median as number)} style={style} />
                  </g>
                ))}
              </g>
            )
          })}
        </svg>
      </div>
    </figure>
  )
}

export function RatioCharts({
  frame,
  cells,
  sizes,
  densities,
  algorithmKeys,
  metric,
}: {
  cells: readonly RatioCell[]
  sizes: readonly number[]
  densities: readonly number[]
  algorithmKeys: readonly string[]
  metric: Metric
  frame: FrameText
}) {
  const visible = cells.filter(
    (c) => algorithmKeys.includes(c.algorithmKey) && (c.gridSize === null || sizes.includes(c.gridSize)) && (c.density === null || densities.includes(c.density)),
  )
  const domain = ratioDomain(visible, metric)
  // With several sizes, the pooled panel comes first: it is the headline, the sizes show how it varies.
  const panels: (number | null)[] = sizes.length > 1 ? [null, ...sizes] : [...sizes]
  const rows = visible
    .slice()
    .sort((a, b) => (a.gridSize ?? 0) - (b.gridSize ?? 0) || algorithmKeys.indexOf(a.algorithmKey) - algorithmKeys.indexOf(b.algorithmKey) || (a.density ?? 2) - (b.density ?? 2))
    .map((c) => {
      const v = metricOf(c, metric)
      return [
        `${c.gridSize === null ? 'all sizes' : formatGrid(c.gridSize)} · ${c.density === null ? 'all' : formatDensity(c.density)} · ${algorithmStyle(c.algorithmKey).label}`,
        formatCount(v.n),
        formatRatio(v.median),
        v.ciLow !== null && v.ciHigh !== null ? `${formatRatio(v.ciLow)} – ${formatRatio(v.ciHigh)}` : '—',
      ]
    })

  return (
    <ChartFrame {...frame} legend={<Legend items={algorithmKeys.map(algorithmStyle)} />} table={<DataTable head={['Grid · density · algorithm', 'n maps', 'Median ratio', '95% CI']} rows={rows} />}>
      <div className={`grid gap-x-6 gap-y-5 ${panels.length === 3 ? 'lg:grid-cols-3' : panels.length > 1 ? 'md:grid-cols-2' : ''}`}>
        {panels.map((size) => (
          <RatioPanel key={size ?? 'all'} size={size} cells={visible} densities={densities} algorithmKeys={algorithmKeys} metric={metric} domain={domain} />
        ))}
      </div>
    </ChartFrame>
  )
}

/* ------------------------------------------------------------------ 3. Path quality */

const ROW_HEIGHT = 30
const QUALITY_MARGIN = { top: 4, right: 8, bottom: 26, left: 76 }
/** Width reserved right of the bars for the value labels. */
const VALUE_COLUMN = 116

/** Rounds a gap axis maximum up to 1, 2 or 5 × 10^k so the ticks are readable. */
function niceMax(value: number): number {
  if (value <= 0) return 0.01
  const k = Math.floor(Math.log10(value))
  for (const mul of [1, 2, 5, 10]) if (mul * 10 ** k >= value) return mul * 10 ** k
  return 10 ** (k + 1)
}

function QualityBars({
  rows,
  max,
  ticks,
  ariaLabel,
}: {
  rows: readonly { key: string; style: SeriesStyle; bar: number | null; tick?: number | null; text: string; sub: string }[]
  max: number
  ticks: readonly number[]
  ariaLabel: string
}) {
  const [ref, width] = useWidth()
  const m = QUALITY_MARGIN
  const plotW = Math.max(40, width - m.left - m.right - VALUE_COLUMN)
  const height = m.top + rows.length * ROW_HEIGHT + m.bottom
  const xAt = (v: number) => m.left + (plotW * v) / max
  const bottom = m.top + rows.length * ROW_HEIGHT
  return (
    <div ref={ref}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel} className="block overflow-visible">
        <title>{ariaLabel}</title>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={xAt(t)} x2={xAt(t)} y1={m.top} y2={bottom} className="stroke-line" strokeWidth={1} />
            <text x={xAt(t)} y={bottom + 14} textAnchor="middle" className={TICK_TEXT}>
              {formatPercent(t, t > 0 && t < 0.01 ? 1 : 0)}
            </text>
          </g>
        ))}
        {rows.map((row, i) => {
          const y = m.top + i * ROW_HEIGHT
          const barY = y + 8
          const barH = ROW_HEIGHT - 16
          return (
            <g key={row.key}>
              <text x={m.left - 8} y={y + ROW_HEIGHT / 2} dy="0.32em" textAnchor="end" className="fill-fg font-sans text-xs">
                {row.style.label}
              </text>
              {row.bar !== null && row.bar > 0 && (
                <rect x={m.left} y={barY} width={xAt(row.bar) - m.left} height={barH} className={row.style.fill} />
              )}
              {/* A zero-length bar is still a value: mark it on the axis. */}
              {row.bar === 0 && <line x1={m.left} x2={m.left} y1={barY - 2} y2={barY + barH + 2} className={row.style.stroke} strokeWidth={2} />}
              {row.tick != null && (
                <line x1={xAt(row.tick)} x2={xAt(row.tick)} y1={barY - 3} y2={barY + barH + 3} className={row.style.stroke} strokeWidth={1.5} />
              )}
              <text x={m.left + plotW + 10} y={y + ROW_HEIGHT / 2} dy="0.32em" className="fill-fg font-mono text-[11px] tabular-nums">
                {row.text}
                <tspan className="fill-subtle"> {row.sub}</tspan>
              </text>
            </g>
          )
        })}
        <line x1={m.left} x2={m.left} y1={m.top} y2={bottom} className="stroke-muted" strokeWidth={1} />
      </svg>
    </div>
  )
}

export function QualityChart({
  frame,
  cells,
  algorithmKeys,
}: {
  frame: FrameText
  cells: readonly QualityCell[]
  algorithmKeys: readonly string[]
}) {
  const pooled = algorithmKeys
    .map((key) => cells.find((c) => c.algorithmKey === key && c.gridSize === null))
    .filter((c): c is QualityCell => c !== undefined)
  const gapMax = niceMax(Math.max(0, ...pooled.map((c) => c.maxGap ?? 0)))
  const gapTicks = [0, gapMax / 2, gapMax]

  const shareRows = pooled.map((c) => ({
    key: c.algorithmKey,
    style: algorithmStyle(c.algorithmKey),
    bar: c.shareSuboptimal,
    text: formatPercent(c.shareSuboptimal),
    sub: `n ${formatCount(c.n)}`,
  }))
  const gapRows = pooled.map((c) => ({
    key: c.algorithmKey,
    style: algorithmStyle(c.algorithmKey),
    bar: c.meanGap,
    tick: c.maxGap,
    text: formatPercent(c.meanGap, 2),
    sub: `max ${formatPercent(c.maxGap, 1)}`,
  }))
  const describe = (c: QualityCell) =>
    `${algorithmStyle(c.algorithmKey).label} ${formatPercent(c.shareSuboptimal)} suboptimal, mean gap ${formatPercent(c.meanGap, 2)}, max ${formatPercent(c.maxGap, 1)} (n ${c.n})`

  const rows = cells
    .filter((c) => algorithmKeys.includes(c.algorithmKey))
    .slice()
    .sort((a, b) => algorithmKeys.indexOf(a.algorithmKey) - algorithmKeys.indexOf(b.algorithmKey) || (a.gridSize ?? Infinity) - (b.gridSize ?? Infinity))
    .map((c) => [
      `${algorithmStyle(c.algorithmKey).label} · ${c.gridSize === null ? 'all sizes' : formatGrid(c.gridSize)}`,
      formatCount(c.n),
      formatPercent(c.shareSuboptimal),
      formatPercent(c.meanGap, 2),
      formatPercent(c.maxGap, 2),
    ])

  return (
    <ChartFrame {...frame} table={<DataTable head={['Algorithm · grid', 'n maps', 'Suboptimal', 'Mean gap', 'Max gap']} rows={rows} />}>
      <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
        <figure className="min-w-0">
          <figcaption className="mb-1 text-xs font-medium text-muted">Share of paths longer than optimal</figcaption>
          <QualityBars rows={shareRows} max={1} ticks={[0, 0.5, 1]} ariaLabel={`Share of suboptimal paths: ${pooled.map(describe).join('; ')}.`} />
        </figure>
        <figure className="min-w-0">
          <figcaption className="mb-1 text-xs font-medium text-muted">Optimality gap · bar mean, tick max</figcaption>
          <QualityBars rows={gapRows} max={gapMax} ticks={gapTicks} ariaLabel={`Optimality gap per algorithm: ${pooled.map(describe).join('; ')}.`} />
        </figure>
      </div>
    </ChartFrame>
  )
}

export type { Metric }
