import { useEffect, useId, useState, type ReactNode } from 'react'
import { cellToWorld, GRID, worldToCell, type GridCell } from '../map/coordinates'
import type { DriveStatus, SimEvent } from '../simulation/types'
import { pathLength, type Simulation } from '../simulation/useSimulation'
import type { ExportFormat } from './download'

type TelemetryPanelProps = Pick<
  Simulation,
  'status' | 'goal' | 'path' | 'progress' | 'events' | 'replanCount' | 'runCount' | 'poseRef' | 'tripRef'
> & {
  onExport: (format: ExportFormat) => void
}

/** The pose and trip refs mutate every frame without rendering; the panel samples them at this rate. */
const POLL_INTERVAL_MS = 100

const STATUS_LABEL: Record<DriveStatus, string> = {
  idle: 'Idle',
  moving: 'Moving',
  paused: 'Paused',
  arrived: 'Arrived',
  unreachable: 'No path',
}

const STATUS_DOT: Record<DriveStatus, string> = {
  idle: 'bg-subtle',
  moving: 'bg-accent',
  paused: 'bg-muted',
  arrived: 'bg-fg',
  unreachable: 'bg-warn',
}

/** Sans for labels and words; data values are wrapped in `Data` (mono, tabular). */
const LABEL = 'text-xs font-medium'

interface Sample {
  x: number
  z: number
  heading: number
  distance: number
  elapsed: number
}

function formatCell(cell: GridCell): string {
  return `C${String(cell.col).padStart(2, '0')} R${String(cell.row).padStart(2, '0')}`
}

/** Fixed decimals without a stray "-0.00". */
function formatNumber(value: number, digits: number): string {
  const text = value.toFixed(digits)
  return Number(text) === 0 ? (0).toFixed(digits) : text
}

/** Heading in compass-style degrees 0–359, where 0 faces +Z and 90 faces +X. */
function formatHeading(radians: number): string {
  const degrees = Math.round((((radians * 180) / Math.PI) % 360 + 360) % 360) % 360
  return `${String(degrees).padStart(3, '0')}°`
}

/** A value inside a sentence: mono, one step smaller so it sits at the sans x-height; units stay in sans. */
function Data({ children }: { children: ReactNode }) {
  return <span className="font-mono text-[11px] tabular-nums">{children}</span>
}

function formatEvent(event: SimEvent): ReactNode {
  switch (event.kind) {
    case 'goal-set':
      return (
        <>
          Goal <Data>{formatCell(event.goal)}</Data> · <Data>{formatNumber(event.plannedDistance, 1)}</Data> m planned
        </>
      )
    case 'replanned':
      return event.plannedDistance === null ? (
        'Replanned · no path'
      ) : (
        <>
          Replanned · <Data>{formatNumber(event.plannedDistance, 1)}</Data> m
        </>
      )
    case 'unreachable':
      return (
        <>
          No path to <Data>{formatCell(event.goal)}</Data>
        </>
      )
    case 'paused':
      return 'Paused'
    case 'resumed':
      return 'Resumed'
    case 'cancelled':
      return 'Cancelled'
    case 'arrived':
      return (
        <>
          Arrived · <Data>{formatNumber(event.distance, 1)}</Data> m in <Data>{formatNumber(event.elapsed, 1)}</Data> s
        </>
      )
  }
}

function eventTone(event: SimEvent): string {
  if (event.kind === 'unreachable') return 'text-warn'
  if (event.kind === 'replanned' && event.plannedDistance === null) return 'text-warn'
  if (event.kind === 'arrived') return 'text-accent'
  return 'text-fg'
}

/** Samples the per-frame refs; `null` until the first sample, a tick after mount. */
function useSample({ poseRef, tripRef }: Pick<TelemetryPanelProps, 'poseRef' | 'tripRef'>): Sample | null {
  const [sample, setSample] = useState<Sample | null>(null)

  useEffect(() => {
    const tick = () => {
      const { x, z, heading } = poseRef.current
      const { distance, elapsed } = tripRef.current
      setSample((prev) =>
        prev &&
        prev.x === x &&
        prev.z === z &&
        prev.heading === heading &&
        prev.distance === distance &&
        prev.elapsed === elapsed
          ? prev
          : { x, z, heading, distance, elapsed },
      )
    }
    const first = window.setTimeout(tick, 0)
    const id = window.setInterval(tick, POLL_INTERVAL_MS)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(id)
    }
  }, [poseRef, tripRef])

  return sample
}

function Row({ label, className = '', children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={`flex items-baseline justify-between gap-4 py-[3px] ${className}`}>
      <dt className={`${LABEL} text-muted`}>{label}</dt>
      <dd className="font-mono text-xs text-fg tabular-nums">{children}</dd>
    </div>
  )
}

const DASH = <span className="text-muted">—</span>

/** A measured value with its unit, or a dash when there is nothing real to show. */
function Quantity({ value, digits, unit }: { value: number | null | undefined; digits: number; unit: string }) {
  if (value == null) return DASH
  return (
    <>
      {formatNumber(value, digits)}
      <span className="text-muted"> {unit}</span>
    </>
  )
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="mb-1 text-xs font-semibold text-fg">{children}</h2>
}

/** Download of the recorded drive data (simulation data, see docs/DATA_SCHEMA.md). */
function ExportControls({ runCount, onExport }: { runCount: number; onExport: (format: ExportFormat) => void }) {
  const disabled = runCount === 0
  const button = `${LABEL} pointer-events-auto rounded px-1.5 py-0.5 text-[11px] text-muted transition-colors duration-150 ease-[cubic-bezier(.2,.8,.2,1)] hover:text-fg focus-visible:outline-1 focus-visible:outline-accent disabled:pointer-events-none disabled:text-subtle motion-reduce:transition-none`
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label="Export recorded drives">
      <span className="mr-1 text-[11px] text-subtle">
        <Data>{runCount}</Data> {runCount === 1 ? 'run' : 'runs'}
      </span>
      <button type="button" className={button} disabled={disabled} onClick={() => onExport('json')} title="Download all runs and 10 Hz samples as JSON">
        JSON
      </button>
      <button type="button" className={button} disabled={disabled} onClick={() => onExport('csv')} title="Download runs.csv and samples.csv">
        CSV
      </button>
    </div>
  )
}

function StatusValue({ status }: { status: DriveStatus }) {
  return (
    <span className="inline-flex items-center gap-2 font-sans">
      <span className={`size-1.5 rounded-full ${STATUS_DOT[status]}`} aria-hidden />
      <span className="font-medium">{STATUS_LABEL[status]}</span>
    </span>
  )
}

/**
 * Live readout of the robot: drive status, pose, goal, trip odometry and the event log.
 * Wide screens (xl, ≥1280px): a fixed column on the right. Narrower: a one-line summary that expands on demand,
 * so the grid stays visible by default.
 */
export function TelemetryPanel({
  status,
  goal,
  path,
  progress,
  events,
  replanCount,
  runCount,
  poseRef,
  tripRef,
  onExport,
}: TelemetryPanelProps) {
  const sample = useSample({ poseRef, tripRef })
  const [open, setOpen] = useState(false)
  const detailsId = useId()

  const robotCell = sample ? worldToCell(GRID, sample) : null
  const routeActive = (status === 'moving' || status === 'paused') && path !== null && progress < path.length
  let remaining: number | null = null
  if (sample && routeActive) {
    const next = cellToWorld(GRID, path[progress])
    remaining = Math.hypot(next.x - sample.x, next.z - sample.z) + pathLength(path.slice(progress))
  }
  const goalWorld = goal ? cellToWorld(GRID, goal) : null

  return (
    <aside
      aria-label="Robot telemetry"
      className="pointer-events-none absolute inset-x-4 top-16 xl:inset-x-auto xl:top-[72px] xl:right-8 xl:w-[280px]"
    >
      {/*
        On wide screens the card never reaches the bottom 96 px toolbar zone (72 px top offset + 96 px zone
        + 8 px gap = 176 px); if the log doesn't fit, the log scrolls instead of the card growing.
      */}
      <div className="rounded-md border border-line bg-surface/85 backdrop-blur-sm xl:flex xl:max-h-[calc(100dvh-176px)] xl:flex-col">
        {/* Mobile summary line */}
        <div className="flex items-center gap-3 py-1 pr-1 pl-3 xl:hidden">
          <p className="text-xs text-fg" aria-live="polite">
            <StatusValue status={status} />
          </p>
          <span className="h-4 w-px bg-line" aria-hidden />
          <p className="flex flex-1 gap-3 font-mono text-xs text-fg tabular-nums">
            <span>
              <span className="sr-only">Driven </span>
              <Quantity value={sample?.distance} digits={2} unit="m" />
            </span>
            <span>
              <span className="sr-only">Drive time </span>
              <Quantity value={sample?.elapsed} digits={1} unit="s" />
            </span>
          </p>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((v) => !v)}
            className={`${LABEL} pointer-events-auto flex min-h-8 items-center gap-1.5 rounded px-2.5 text-muted transition-colors duration-150 ease-[cubic-bezier(.2,.8,.2,1)] hover:text-fg focus-visible:outline-1 focus-visible:outline-accent motion-reduce:transition-none ${
              open ? 'bg-elevated text-fg' : ''
            }`}
          >
            Details
            <svg
              viewBox="0 0 10 10"
              className={`size-2.5 ${open ? 'rotate-180' : ''}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden
            >
              <path d="M2 3.5 5 6.5 8 3.5" />
            </svg>
          </button>
        </div>

        <div
          id={detailsId}
          className={`${open ? 'block' : 'hidden'} border-t border-line px-3 pt-2.5 pb-3 xl:flex xl:min-h-0 xl:flex-col xl:border-t-0`}
        >
          <dl>
            <Row label="Status" className="hidden xl:flex">
              <span aria-live="polite">
                <StatusValue status={status} />
              </span>
            </Row>
            <Row label="Position">
              {sample ? (
                <>
                  {formatNumber(sample.x, 2)}, {formatNumber(sample.z, 2)}
                  <span className="text-muted"> m</span>
                </>
              ) : (
                DASH
              )}
            </Row>
            <Row label="Cell">{robotCell ? formatCell(robotCell) : DASH}</Row>
            <Row label="Heading">{sample ? formatHeading(sample.heading) : DASH}</Row>
            <Row label="Goal">
              {goal && goalWorld ? (
                <>
                  {formatCell(goal)}
                  <span className="text-muted">
                    {' · '}
                    {formatNumber(goalWorld.x, 2)}, {formatNumber(goalWorld.z, 2)}
                  </span>
                </>
              ) : (
                DASH
              )}
            </Row>
          </dl>

          <section className="mt-3 border-t border-line pt-2.5">
            <SectionTitle>Trip</SectionTitle>
            <dl>
              <Row label="Driven">
                <Quantity value={sample?.distance} digits={2} unit="m" />
              </Row>
              <Row label="Drive time">
                <Quantity value={sample?.elapsed} digits={1} unit="s" />
              </Row>
              <Row label="Remaining">
                <Quantity value={remaining} digits={2} unit="m" />
              </Row>
              <Row label="Replans">{goal || events.length > 0 ? replanCount : DASH}</Row>
            </dl>
          </section>

          <section className="mt-3 border-t border-line pt-2.5 xl:flex xl:min-h-0 xl:flex-col">
            <div className="flex items-baseline justify-between">
              <SectionTitle>Log</SectionTitle>
              <ExportControls runCount={runCount} onExport={onExport} />
            </div>
            {events.length === 0 ? (
              <p className="text-xs text-muted">No events yet. Set a goal on the grid.</p>
            ) : (
              <ol aria-label="Event log, newest first" className="pointer-events-auto space-y-0.5 xl:min-h-0 xl:overflow-y-auto">
                {events.map((event) => (
                  <li key={event.id} className="flex gap-2.5 text-xs leading-5">
                    <span className="min-w-12 shrink-0 font-mono text-[11px] text-muted tabular-nums">T+{formatNumber(event.time, 1)}s</span>
                    <span className={eventTone(event)}>{formatEvent(event)}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </div>
    </aside>
  )
}
