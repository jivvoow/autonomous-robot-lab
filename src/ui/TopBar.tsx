/**
 * Minimal overlay header. Pointer events are disabled on the wrapper so the
 * 3D canvas underneath stays fully interactive.
 */
export function TopBar() {
  return (
    <header className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between px-5 py-4 sm:px-8 sm:py-6">
      <div className="flex items-center gap-3">
        <span className="size-1.5 rounded-full bg-accent shadow-[0_0_10px] shadow-accent" />
        <h1 className="font-mono text-xs font-medium tracking-[0.2em] text-fg uppercase">
          Autonomous Robot Lab
        </h1>
      </div>
      <p className="hidden font-mono text-[11px] tracking-[0.15em] text-subtle uppercase sm:block">
        v0.2 · Grid simulation
      </p>
    </header>
  )
}
