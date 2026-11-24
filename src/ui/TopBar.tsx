import type { AppView } from './views'

interface TopBarProps {
  view: AppView
  onViewChange: (view: AppView) => void
}

/**
 * Overlay header. Pointer events are disabled on the wrapper so the 3D canvas underneath
 * stays interactive; only the view switch takes pointer events.
 * (Placeholder navigation — the Dashboard agent refines this in Phase 8.)
 */
export function TopBar({ view, onViewChange }: TopBarProps) {
  return (
    <header className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between px-5 py-4 sm:px-8 sm:py-6">
      <div className="flex items-center gap-3">
        <span className="size-1.5 rounded-full bg-accent" />
        <h1 className="font-mono text-xs font-medium tracking-[0.2em] text-fg uppercase">
          Autonomous Robot Lab
        </h1>
      </div>
      <nav className="pointer-events-auto flex gap-1">
        {(['simulation', 'experiments', 'analytics'] as const).map((v) => (
          <button key={v} type="button" aria-current={v === view ? 'page' : undefined} onClick={() => onViewChange(v)} className="font-mono text-[11px] uppercase text-muted">
            {v}
          </button>
        ))}
      </nav>
    </header>
  )
}
