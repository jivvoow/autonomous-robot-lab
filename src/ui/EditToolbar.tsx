import { useEffect } from 'react'
import type { DriveStatus, EditMode } from '../simulation/types'

interface EditToolbarProps {
  mode: EditMode
  onModeChange: (mode: EditMode) => void
  status: DriveStatus
  hasGoal: boolean
  obstacleCount: number
  onClearObstacles: () => void
  onPause: () => void
  onResume: () => void
  onCancel: () => void
}

const MODES: { value: EditMode; label: string; hint: string }[] = [
  { value: 'goal', label: 'Goal', hint: 'Click a cell to set the goal' },
  { value: 'obstacle', label: 'Obstacle', hint: 'Click cells to add or remove obstacles' },
]

const BUTTON =
  'flex min-h-8 items-center gap-2 rounded px-2.5 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(.2,.8,.2,1)] focus-visible:outline-1 focus-visible:outline-accent motion-reduce:transition-none sm:px-3'

const ACTION = `${BUTTON} text-muted enabled:hover:text-fg disabled:cursor-not-allowed disabled:text-subtle/70`

/** Elements whose own Space handling must win over the global pause shortcut. */
function isTypingOrControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return target.closest('input, textarea, select, button, a, [role="radio"]') !== null
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || target.closest('input, textarea, select') !== null
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="hidden rounded-sm border border-line px-1 font-mono text-xs leading-4 font-normal text-subtle md:inline">
      {children}
    </kbd>
  )
}

/** Bottom toolbar: chooses what a grid click does, clears obstacles, and pauses, resumes or cancels the drive. */
export function EditToolbar({
  mode,
  onModeChange,
  status,
  hasGoal,
  obstacleCount,
  onClearObstacles,
  onPause,
  onResume,
  onCancel,
}: EditToolbarProps) {
  const hint = MODES.find((m) => m.value === mode)?.hint
  const canToggle = status === 'moving' || status === 'paused'
  const isPaused = status === 'paused'

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === ' ' && !isTypingOrControl(event.target)) {
        if (status === 'moving') onPause()
        else if (status === 'paused') onResume()
        else return
        event.preventDefault()
      } else if (event.key === 'Escape' && !isTyping(event.target) && hasGoal) {
        onCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [status, hasGoal, onPause, onResume, onCancel])

  return (
    // The whole stack (hint + toolbar) stays inside the bottom 96 px the scene keeps free of the grid:
    // 20 px hint + 8 px gap + 42 px toolbar + 24 px bottom inset = 94 px.
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 px-4 pb-6">
      <p className="text-center text-[13px] leading-5 break-keep text-muted">{hint}</p>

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
                className={`${BUTTON} ${active ? 'bg-elevated text-fg' : 'text-muted hover:text-fg'}`}
              >
                {m.label}
              </button>
            )
          })}
        </div>
        {/* Narrow screens show only "Clear"; the accessible name keeps the full label. */}
        <button
          type="button"
          disabled={obstacleCount === 0}
          onClick={onClearObstacles}
          aria-label="Clear obstacles"
          title={
            obstacleCount === 0
              ? 'No obstacles to clear'
              : `Remove all ${obstacleCount} ${obstacleCount === 1 ? 'obstacle' : 'obstacles'}`
          }
          className={ACTION}
        >
          <span>
            Clear<span className="hidden sm:inline"> obstacles</span>
          </span>
        </button>

        <span className="mx-1 h-5 w-px bg-line" aria-hidden />

        <button
          type="button"
          disabled={!canToggle}
          onClick={isPaused ? onResume : onPause}
          aria-keyshortcuts="Space"
          title={isPaused ? 'Resume driving (Space)' : 'Pause (Space)'}
          className={`${ACTION} min-w-[4.75rem] justify-center md:min-w-[8.25rem]`}
        >
          {isPaused ? 'Resume' : 'Pause'}
          <Kbd>Space</Kbd>
        </button>
        <button
          type="button"
          disabled={!hasGoal}
          onClick={onCancel}
          aria-keyshortcuts="Escape"
          title="Cancel the goal (Esc)"
          className={ACTION}
        >
          Cancel
          <Kbd>Esc</Kbd>
        </button>
      </div>
    </div>
  )
}
