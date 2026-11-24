import type { ExperimentData } from '../../benchmark/analytics'

export interface AnalyticsViewProps {
  /** Latest experiment run in this browser session, if any. */
  browserRun: ExperimentData | null
}

/** Placeholder until the Dashboard agent implements the view. */
export function AnalyticsView(_props: AnalyticsViewProps) {
  return null
}
