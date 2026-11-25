import { useEffect, useId, useState, type ReactNode } from 'react'
import { cellToWorld, GRID, worldToCell, type GridCell } from '../map/coordinates'
import type { DriveStatus, PlannerId, PolicyStopReason, SimEvent } from '../simulation/types'
import { pathLength, type Simulation } from '../simulation/useSimulation'
import { Segmented, type SegmentOption } from './controls'
import type { ExportFormat } from './download'

type TelemetryPanelProps = Pick<
  Simulation,
  'status' | 'goal' | 'path' | 'progress' | 'events' | 'replanCount' | 'runCount' | 'poseRef' | 'tripRef'
> & {
  onExport: (format: ExportFormat) => void
  planner: PlannerId
  policyStatus: 'idle' | 'loading' | 'ready' | 'error'
  onSelectPlanner: (next: PlannerId) => void
}

/** The pose and trip refs mutate every frame without rendering; the panel samples them at this rate. */
const POLL_INTERVAL_MS = 100

const STATUS_LABEL: Record<DriveStatus, string> = {
  idle: 'Idle',
  moving: 'Moving',
  paused: 'Paused',
  arrived: 'Arrived',
  unreachable: 'No path',
  stuck: 'Stuck',
}

const STATUS_DOT: Record<DriveStatus, string> = {
  idle: 'bg-subtle',
  moving: 'bg-accent',
  paused: 'bg-muted',
  arrived: 'bg-fg',
  unreachable: 'bg-warn',
  stuck: 'bg-warn',
}

/** Sans for labels and words; data values are wrapped in `Data` (mono, tabular). */
const LABEL = 'text-[13px] font-medium'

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
  return <span className="font-mono text-xs tabular-nums">{children}</span>
}

const STOP_REASON: Record<PolicyStopReason, string> = {
  loop: 'loop',
  no_valid_action: 'no valid move',
  step_limit: 'step limit',
}

function Meters({ value }: { value: number }) {
  return (
    <>
      <Data>{formatNumber(value, 1)}</Data> m
    </>
  )
}

/**
 * Log line for one event. `planner` is who planned the goal the event belongs to (undefined when that
 * goal's `goal-set` has already scrolled out of the log): a policy route that ends short of the goal
 * is not proof that no path exists, so it is worded differently from an A* "no path".
 */
function formatEvent(event: SimEvent, planner: PlannerId | undefined): ReactNode {
  switch (event.kind) {
    case 'goal-set':
      return (
        <>
          Goal <Data>{formatCell(event.goal)}</Data> · <Meters value={event.plannedDistance} /> planned
          {event.planner === 'mlp_policy' && (
            <>
              {' '}
              <span className="whitespace-nowrap text-muted">
                {event.referenceDistance === null ? (
                  '(A*: no path)'
                ) : (
                  <>
                    (A* <Meters value={event.referenceDistance} />)
                  </>
                )}
              </span>
            </>
          )}
        </>
      )
    case 'replanned':
      if (event.plannedDistance !== null) {
        return (
          <>
            Replanned · <Meters value={event.plannedDistance} />
          </>
        )
      }
      if (planner === 'astar') return 'Replanned · no path'
      if (planner === 'mlp_policy') return 'Replanned · policy stops short'
      return 'Replanned · goal not reached'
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
      return 'Goal cancelled'
    case 'policy-stuck':
      return event.moves === 0 ? (
        `Policy stuck (${STOP_REASON[event.reason]}) at start`
      ) : (
        <>
          Policy stuck ({STOP_REASON[event.reason]}) after <Data>{event.moves}</Data> {event.moves === 1 ? 'move' : 'moves'}
        </>
      )
    case 'obstacles-cleared':
      return (
        <>
          Cleared <Data>{event.removed}</Data> {event.removed === 1 ? 'obstacle' : 'obstacles'}
        </>
      )
    case 'arrived':
      return (
        <>
          Arrived · <Meters value={event.distance} /> in <Data>{formatNumber(event.elapsed, 1)}</Data> s
        </>
      )
    default: {
      // A new SimEvent kind fails to compile here until it gets a log line.
      const unhandled: never = event
      return unhandled
    }
  }
}

function eventTone(event: SimEvent): string {
  if (event.kind === 'unreachable' || event.kind === 'policy-stuck') return 'text-warn'
  if (event.kind === 'replanned' && event.plannedDistance === null) return 'text-warn'
  if (event.kind === 'arrived') return 'text-accent'
  return 'text-fg'
}

/**
 * The planner behind each logged event (index-aligned with `events`, newest first).
 * Switching planner cancels the goal, so every event after a `goal-set` belongs to that planner;
 * events whose `goal-set` has scrolled out of the log stay undefined.
 */
function plannersByEvent(events: readonly SimEvent[]): (PlannerId | undefined)[] {
  const result: (PlannerId | undefined)[] = new Array(events.length)
  let current: PlannerId | undefined
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event.kind === 'goal-set') current = event.planner
    else if (event.kind === 'unreachable') current = 'astar'
    result[i] = current
  }
  return result
}

/**
 * The A* optimum for the current goal, from the newest log entries: a number in meters, `null` when
 * A* found no path, or undefined when the log can't tell (no goal, or its `goal-set` scrolled out).
 * For an A* goal a replan's distance is the new optimum; for a policy goal the reference is only
 * known as planned from the goal's start, so it is dropped once the policy replans.
 */
function referenceDistance(events: readonly SimEvent[], goal: GridCell | null): number | null | undefined {
  if (!goal) return undefined
  let replan: number | null | undefined
  for (const event of events) {
    if (event.kind === 'cancelled') return undefined
    if (event.kind === 'replanned') {
      if (replan === undefined) replan = event.plannedDistance
      continue
    }
    if (event.kind !== 'goal-set' && event.kind !== 'unreachable') continue
    if (event.goal.col !== goal.col || event.goal.row !== goal.row) return undefined
    if (event.kind === 'unreachable') return replan === undefined ? null : replan
    if (event.planner === 'astar') return replan === undefined ? event.referenceDistance : replan
    return replan === undefined ? event.referenceDistance : undefined
  }
  return undefined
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
    <div className={`flex items-baseline justify-between gap-4 py-0.5 ${className}`}>
      <dt className={`${LABEL} text-muted`}>{label}</dt>
      <dd className="font-mono text-[13px] text-fg tabular-nums">{children}</dd>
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
  return <h2 className="mb-1 text-[13px] font-semibold text-fg">{children}</h2>
}

/** Download of the recorded drive data (simulation data, see docs/DATA_SCHEMA.md). */
function ExportControls({ runCount, onExport }: { runCount: number; onExport: (format: ExportFormat) => void }) {
  const disabled = runCount === 0
  const button = `pointer-events-auto rounded px-1.5 py-0.5 text-xs font-medium text-muted transition-colors duration-150 ease-[cubic-bezier(.2,.8,.2,1)] hover:text-fg focus-visible:outline-1 focus-visible:outline-accent disabled:pointer-events-none disabled:text-subtle motion-reduce:transition-none`
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label="Export drive records">
      <span className="mr-1 text-xs text-subtle">
        <Data>{runCount}</Data> {runCount === 1 ? 'run' : 'runs'}
      </span>
      <button type="button" className={button} disabled={disabled} onClick={() => onExport('json')} title="Download all runs and their 10 Hz samples as JSON">
        JSON
      </button>
      <button type="button" className={button} disabled={disabled} onClick={() => onExport('csv')} title="Download runs.csv and samples.csv">
        CSV
      </button>
    </div>
  )
}

const SWITCH_NOTE = 'Switching planner cancels the goal in progress.'

/**
 * Planner choice for new goals. The MLP option doubles as the model's load state: disabled while
 * the model downloads, and clicking it again after a failed load retries.
 */
function PlannerRow({
  planner,
  policyStatus,
  onSelect,
}: {
  planner: PlannerId
  policyStatus: TelemetryPanelProps['policyStatus']
  onSelect: (next: PlannerId) => void
}) {
  const loading = policyStatus === 'loading'
  const failed = policyStatus === 'error'
  const options: SegmentOption<PlannerId>[] = [
    { value: 'astar', label: 'A*', title: `Full-map A* search: the shortest route. ${SWITCH_NOTE}` },
    {
      value: 'mlp_policy',
      label: loading ? 'Loading model…' : 'MLP policy',
      disabled: loading,
      title: failed
        ? 'The model failed to load. Click to try again.'
        : `Imitation-learned MLP that sees only the 11×11 cells around the robot. Routes are its step-by-step decisions; it can get stuck in loops. ${SWITCH_NOTE}`,
    },
  ]
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 py-0.5">
      <dt className={`${LABEL} text-muted`}>Planner</dt>
      <dd className="pointer-events-auto">
        <Segmented label="Planner" value={planner} options={options} onChange={onSelect} dense />
      </dd>
      {/* Announces loading to screen readers; a failure is also shown, since a tooltip alone is easy to miss. */}
      <dd role="status" className={failed ? 'basis-full pt-1 text-right text-xs text-warn' : 'sr-only'}>
        {loading ? 'Loading model…' : failed ? 'Model failed to load. Click MLP policy to retry.' : ''}
      </dd>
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
  planner,
  policyStatus,
  onSelectPlanner,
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
  const reference = referenceDistance(events, goal)
  const eventPlanners = plannersByEvent(events)

  return (
    <aside
      aria-label="Robot telemetry"
      className="pointer-events-none absolute inset-x-4 top-16 break-keep xl:inset-x-auto xl:top-[72px] xl:right-8 xl:w-[280px]"
    >
      {/*
        On wide screens the card never reaches the bottom 96 px toolbar zone (72 px top offset + 96 px zone
        + 8 px gap = 176 px); if the log doesn't fit, the log scrolls instead of the card growing.
      */}
      <div className="rounded-md border border-line bg-surface/85 backdrop-blur-sm xl:flex xl:max-h-[calc(100dvh-176px)] xl:flex-col">
        {/* Mobile summary line */}
        <div className="flex items-center gap-3 py-1 pr-1 pl-3 xl:hidden">
          <p className="text-[13px] text-fg" aria-live="polite">
            <StatusValue status={status} />
          </p>
          <span className="h-4 w-px bg-line" aria-hidden />
          <p className="flex flex-1 gap-3 font-mono text-[13px] text-fg tabular-nums">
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
            <PlannerRow planner={planner} policyStatus={policyStatus} onSelect={onSelectPlanner} />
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
              <Row label="A* optimal">
                {reference === null ? <span className="font-sans text-muted">No path</span> : <Quantity value={reference} digits={2} unit="m" />}
              </Row>
            </dl>
          </section>

          <section className="mt-3 border-t border-line pt-2.5 xl:flex xl:min-h-0 xl:flex-col">
            <div className="flex items-baseline justify-between">
              <SectionTitle>Log</SectionTitle>
              <ExportControls runCount={runCount} onExport={onExport} />
            </div>
            {events.length === 0 ? (
              <p className="text-[13px] text-muted">No events yet. Click a cell to set a goal.</p>
            ) : (
              <ol aria-label="Event log, newest first" className="pointer-events-auto space-y-0.5 [scrollbar-color:var(--color-line)_transparent] [scrollbar-width:thin] xl:min-h-0 xl:overflow-y-auto">
                {events.map((event, i) => (
                  <li key={event.id} className="flex gap-2.5 text-[13px] leading-5">
                    <span className="min-w-14 shrink-0 font-mono text-xs text-muted tabular-nums">T+{formatNumber(event.time, 1)}s</span>
                    <span className={eventTone(event)}>{formatEvent(event, eventPlanners[i])}</span>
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
