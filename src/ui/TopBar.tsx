import { FOCUS, LABEL } from './controls'
import type { AppView } from './views'

interface TopBarProps {
  view: AppView
  onViewChange: (view: AppView) => void
}

/** `short` is shown below the sm breakpoint; it is a prefix of the full name so the accessible name still contains it. */
const VIEWS: { value: AppView; label: string; short: string }[] = [
  { value: 'simulation', label: 'Simulation', short: 'Sim' },
  { value: 'experiments', label: 'Experiments', short: 'Exp' },
  { value: 'analytics', label: 'Analytics', short: 'Analytics' },
]

/**
 * Fixed-height header (h-14, mirrored by TOP_BAR_SPACE in the page views).
 * Over the simulation it stays transparent with pointer events off so the canvas stays draggable;
 * over the page views it gets the base background and a rule so scrolled content doesn't show through.
 */
export function TopBar({ view, onViewChange }: TopBarProps) {
  const overScene = view === 'simulation'
  return (
    <header
      className={`pointer-events-none absolute inset-x-0 top-0 z-10 flex h-14 items-center justify-between gap-2 px-4 sm:px-8 ${
        overScene ? '' : 'border-b border-line bg-base'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
        <h1 className="truncate font-mono text-[11px] font-medium tracking-[0.06em] text-fg uppercase sm:text-xs sm:tracking-[0.2em]">
          Autonomous Robot Lab
        </h1>
      </div>
      <nav aria-label="Views" className="pointer-events-auto shrink-0">
        <ul className="flex gap-0.5 rounded-md border border-line bg-surface/85 p-0.5 backdrop-blur-sm">
          {VIEWS.map((v) => {
            const active = v.value === view
            return (
              <li key={v.value}>
                <button
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  aria-label={v.label}
                  onClick={() => onViewChange(v.value)}
                  className={`${LABEL} flex min-h-8 items-center rounded px-1.5 tracking-[0.06em] transition-colors duration-150 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none sm:px-3 sm:tracking-[0.15em] ${FOCUS} ${
                    active ? 'bg-elevated text-fg' : 'text-muted hover:text-fg'
                  }`}
                >
                  <span className="sm:hidden">{v.short}</span>
                  <span className="hidden sm:inline">{v.label}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </nav>
    </header>
  )
}
