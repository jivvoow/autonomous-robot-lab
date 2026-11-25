import type { ReactNode } from 'react'

/*
 * Small shared primitives for the full-page views (Experiments, Analytics) and the top bar.
 * Same vocabulary as the simulation toolbar: sans labels in sentence case, mono only for data values,
 * line borders, elevated = selected.
 */

/** Control and label text: 13 px sans, medium weight. Colour is set per use. */
export const LABEL = 'font-sans text-[13px] font-medium'

const EASE = 'transition-colors duration-150 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none'

export const FOCUS = 'focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-accent'

/** Text-only button used for secondary actions (downloads, table toggles). */
export const QUIET_BUTTON = `${LABEL} inline-flex min-h-8 items-center gap-1.5 rounded px-2 text-muted ${EASE} ${FOCUS} enabled:hover:text-fg hover:text-fg disabled:cursor-not-allowed disabled:text-subtle`

/** Download link or button showing a literal file name, so mono like other data. */
export const FILE_BUTTON = `inline-flex min-h-8 items-center rounded px-2 font-mono text-xs text-muted underline decoration-line underline-offset-2 ${EASE} ${FOCUS} hover:text-fg hover:decoration-muted`

/** Bordered button for the one primary action of a section. */
export const PRIMARY_BUTTON = `${LABEL} inline-flex min-h-9 items-center justify-center gap-2 rounded border border-line bg-elevated px-4 text-fg ${EASE} ${FOCUS} enabled:hover:border-muted disabled:cursor-not-allowed disabled:text-subtle`

/** Content offset under the fixed-height top bar (see TopBar). */
export const TOP_BAR_SPACE = 'h-14 shrink-0'

/**
 * Content column of the full-page views: 1440 px including the 32 px side padding, so up to a 1440 px
 * viewport its edges line up with the top bar's title and nav; wider screens centre it.
 * Running text inside keeps its own max width.
 */
export const PAGE_COLUMN = 'mx-auto w-full max-w-[1440px] px-4 sm:px-8'

export interface SegmentOption<T extends string> {
  value: T
  label: ReactNode
  disabled?: boolean
  title?: string
}

/** Single-choice segmented control (radio semantics). */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  dense = false,
}: {
  label: string
  value: T
  options: readonly SegmentOption<T>[]
  onChange: (value: T) => void
  /** Shorter segments for a row inside the telemetry panel. */
  dense?: boolean
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex gap-0.5 rounded-md border border-line bg-surface p-0.5">
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={option.disabled}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={`${LABEL} flex items-center rounded ${dense ? 'min-h-6 px-2' : 'min-h-7 px-2.5'} ${EASE} ${FOCUS} disabled:cursor-not-allowed disabled:text-subtle/70 ${
              active ? 'bg-elevated text-fg' : 'text-muted enabled:hover:text-fg'
            }`}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/**
 * Multi-choice toggle rendered as a real checkbox, so forms and screen readers get native semantics.
 * Text is mono because chips mostly hold values (20×20, 10%); wrap names in `font-sans`.
 */
export function Chip({
  checked,
  onChange,
  disabled,
  title,
  dense = false,
  children,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  title?: string
  /** Shorter chip for filter bars, where several groups share one row. */
  dense?: boolean
  children: ReactNode
}) {
  return (
    <label
      title={title}
      className={`inline-flex cursor-pointer items-center rounded border font-mono tabular-nums ${
        dense ? 'min-h-7 gap-1.5 px-1.5 text-xs' : 'min-h-8 gap-2 px-2.5 text-[13px]'
      } ${EASE} has-focus-visible:outline-1 has-focus-visible:outline-offset-1 has-focus-visible:outline-accent has-disabled:cursor-not-allowed ${
        checked ? 'border-muted/60 bg-elevated text-fg' : 'border-line text-muted hover:text-fg'
      }`}
    >
      <input
        type="checkbox"
        className="sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span
        aria-hidden
        className={`grid size-3 place-items-center rounded-[2px] border ${checked ? 'border-fg bg-fg' : 'border-subtle'}`}
      >
        {checked && (
          <svg viewBox="0 0 10 10" className="size-2.5 stroke-base" fill="none" strokeWidth="1.8">
            <path d="M2 5.2 4.2 7.3 8 2.8" />
          </svg>
        )}
      </span>
      {children}
    </label>
  )
}

/** Small section heading in the telemetry-panel style. */
export function SectionLabel({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="text-[13px] font-semibold text-fg">
      {children}
    </h2>
  )
}

/**
 * Full-page view shell: reserves the top bar's height, then scrolls its own content
 * so the scrollbar never runs under the header. `break-keep` stops Korean text from breaking inside words.
 */
export function ViewPage({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col bg-base">
      <div className={TOP_BAR_SPACE} aria-hidden />
      <section aria-label={label} className="min-h-0 flex-1 overflow-y-auto break-keep">
        {children}
      </section>
    </div>
  )
}
