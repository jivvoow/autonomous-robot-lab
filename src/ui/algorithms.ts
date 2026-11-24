/*
 * Labels and series colours for the benchmark views. Defined once so an algorithm has the same
 * colour in every chart, legend and table.
 *
 * The palette is a lightness ramp rather than distinct hues (tokens from src/index.css):
 * Dijkstra (the baseline) is muted, A* is full foreground, and Weighted A* runs from dim to full
 * `series` as w grows — the ordering of w is meaningful, and a ramp stays readable for colour-blind users.
 */

export type MarkerShape = 'circle' | 'square' | 'diamond' | 'triangle'

export interface SeriesStyle {
  label: string
  marker: MarkerShape
  /** SVG stroke class. */
  stroke: string
  /** SVG fill class. */
  fill: string
  /** Background class for HTML swatches. */
  swatch: string
}

const STYLES: Record<string, SeriesStyle> = {
  dijkstra: { label: 'Dijkstra', marker: 'circle', stroke: 'stroke-muted', fill: 'fill-muted', swatch: 'bg-muted' },
  astar: { label: 'A*', marker: 'circle', stroke: 'stroke-fg', fill: 'fill-fg', swatch: 'bg-fg' },
  'weighted-astar-w1.5': { label: 'WA* w=1.5', marker: 'square', stroke: 'stroke-series/45', fill: 'fill-series/45', swatch: 'bg-series/45' },
  'weighted-astar-w2': { label: 'WA* w=2', marker: 'diamond', stroke: 'stroke-series/70', fill: 'fill-series/70', swatch: 'bg-series/70' },
  'weighted-astar-w3': { label: 'WA* w=3', marker: 'triangle', stroke: 'stroke-series', fill: 'fill-series', swatch: 'bg-series' },
}

const FALLBACK: Omit<SeriesStyle, 'label'> = { marker: 'circle', stroke: 'stroke-subtle', fill: 'fill-subtle', swatch: 'bg-subtle' }

/** Display order: baseline first, then by increasing greediness. */
const ORDER = ['dijkstra', 'astar', 'weighted-astar-w1.5', 'weighted-astar-w2', 'weighted-astar-w3']

export function algorithmStyle(key: string): SeriesStyle {
  const known = STYLES[key]
  if (known) return known
  const weight = /^weighted-astar-w(.+)$/.exec(key)
  return { label: weight ? `WA* w=${weight[1]}` : key, ...FALLBACK }
}

export function compareAlgorithmKeys(a: string, b: string): number {
  const ia = ORDER.indexOf(a)
  const ib = ORDER.indexOf(b)
  if (ia !== -1 && ib !== -1) return ia - ib
  if (ia !== -1) return -1
  if (ib !== -1) return 1
  return a.localeCompare(b)
}

/** Grid sizes are ordinal too: larger maps get dimmer neutrals. Markers differ as well. */
const SIZE_STYLES: readonly Omit<SeriesStyle, 'label'>[] = [
  { marker: 'circle', stroke: 'stroke-fg', fill: 'fill-fg', swatch: 'bg-fg' },
  { marker: 'square', stroke: 'stroke-muted', fill: 'fill-muted', swatch: 'bg-muted' },
  { marker: 'triangle', stroke: 'stroke-subtle', fill: 'fill-subtle', swatch: 'bg-subtle' },
]

export function sizeStyle(index: number, size: number): SeriesStyle {
  return { label: formatGrid(size), ...SIZE_STYLES[Math.min(index, SIZE_STYLES.length - 1)] }
}

export function formatGrid(size: number): string {
  return `${size}×${size}`
}

/** Densities are stored as fractions (0.05); shown as whole percents. */
export function formatDensity(density: number): string {
  return `${Math.round(density * 1000) / 10}%`
}

export function formatPercent(share: number | null, digits = 1): string {
  return share === null ? '—' : `${(share * 100).toFixed(digits)}%`
}

export function formatCount(value: number): string {
  return value.toLocaleString('en-US')
}
