import type { DriveStatus, EditMode } from '../simulation/types'

interface EditToolbarProps {
  mode: EditMode
  onModeChange: (mode: EditMode) => void
  status: DriveStatus
}

const MODES: { value: EditMode; label: string; hint: string }[] = [
  { value: 'goal', label: 'Goal', hint: 'Click a cell to send the robot' },
  { value: 'obstacle', label: 'Obstacle', hint: 'Click cells to add or remove obstacles' },
]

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

/** Bottom toolbar: chooses what a grid click does and shows the robot's drive state. */
export function EditToolbar({ mode, onModeChange, status }: EditToolbarProps) {
  const hint = MODES.find((m) => m.value === mode)?.hint

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-3 px-4 pb-5 sm:pb-8">
      <p className="font-mono text-[11px] tracking-[0.12em] text-muted uppercase">{hint}</p>

      <div className="pointer-events-auto flex items-center gap-1 rounded-md border border-line bg-surface/85 p-1 backdrop-blur-sm">
        <div role="radiogroup" aria-label="Click action" className="flex gap-1">
          {MODES.map((m) => {
            const active = m.value === mode
            return (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onModeChange(m.value)}
                className={`rounded px-3 py-1.5 font-mono text-[11px] tracking-[0.15em] uppercase transition-colors focus-visible:outline-1 focus-visible:outline-accent ${
                  active ? 'bg-elevated text-fg' : 'text-muted hover:text-fg'
                }`}
              >
                {m.label}
              </button>
            )
          })}
        </div>

        <span className="mx-1 h-5 w-px bg-line" aria-hidden />

        <p
          className="flex min-w-24 items-center gap-2 px-2 font-mono text-[11px] tracking-[0.15em] text-muted uppercase"
          aria-live="polite"
        >
          <span className={`size-1.5 rounded-full ${STATUS_DOT[status]}`} aria-hidden />
          {STATUS_LABEL[status]}
        </p>
      </div>
    </div>
  )
}
