import type { ExperimentData } from '../../benchmark/analytics'

export interface ExperimentsViewProps {
  /** Called with the typed results when a browser run finishes. */
  onComplete: (data: ExperimentData) => void
  /** Switches to the Analytics view. */
  onOpenAnalytics: () => void
}

/** Placeholder until the Dashboard agent implements the view. */
export function ExperimentsView(_props: ExperimentsViewProps) {
  return null
}
