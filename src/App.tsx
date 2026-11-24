import { lazy, Suspense, useMemo, useState } from 'react'
import type { ExperimentData } from './benchmark/analytics'
import type { GridCell } from './map/coordinates'
import { listObstacles } from './map/gridMap'
import { RobotController } from './robot/RobotController'
import { SimulationCanvas } from './scene/SimulationCanvas'
import type { EditMode } from './simulation/types'
import { compactTimestamp, useSimulation } from './simulation/useSimulation'
import { downloadDriveDataset } from './ui/download'
import { EditToolbar } from './ui/EditToolbar'
import { TelemetryPanel } from './ui/TelemetryPanel'
import { TopBar } from './ui/TopBar'
import type { AppView } from './ui/views'

// Experiments and Analytics are separate chunks, loaded the first time they are opened.
const ExperimentsView = lazy(() =>
  import('./ui/experiments/ExperimentsView').then((m) => ({ default: m.ExperimentsView })),
)
const AnalyticsView = lazy(() =>
  import('./ui/analytics/AnalyticsView').then((m) => ({ default: m.AnalyticsView })),
)

export default function App() {
  const sim = useSimulation()
  const [mode, setMode] = useState<EditMode>('goal')
  const [view, setView] = useState<AppView>('simulation')
  // Views stay mounted after their first visit so a running experiment survives tab switches.
  const [visited, setVisited] = useState<ReadonlySet<AppView>>(() => new Set(['simulation']))
  const [browserRun, setBrowserRun] = useState<ExperimentData | null>(null)

  const openView = (next: AppView) => {
    setView(next)
    setVisited((current) => (current.has(next) ? current : new Set([...current, next])))
  }
  const simulationActive = view === 'simulation'

  const obstacles = useMemo(() => listObstacles(sim.map), [sim.map])

  const handleCellClick = (cell: GridCell) => {
    if (mode === 'goal') sim.setGoalAt(cell)
    else sim.toggleObstacleAt(cell)
  }

  return (
    <main className="relative h-full w-full overflow-hidden bg-base">
      <div className="absolute inset-0" hidden={!simulationActive}>
        <SimulationCanvas
          active={simulationActive}
          obstacles={obstacles}
          goal={sim.goal}
          goalReachable={sim.status !== 'unreachable'}
          path={sim.path}
          pathProgress={sim.progress}
          onCellClick={handleCellClick}
        >
          <RobotController
            path={sim.path}
            poseRef={sim.poseRef}
            tripRef={sim.tripRef}
            paused={sim.status === 'paused'}
            onProgress={sim.reportProgress}
            onComplete={sim.reportRouteComplete}
            onFrame={sim.reportFrame}
          />
        </SimulationCanvas>
      </div>
      <TopBar view={view} onViewChange={openView} />
      {simulationActive && (
        <>
          <TelemetryPanel
            status={sim.status}
            goal={sim.goal}
            path={sim.path}
            progress={sim.progress}
            events={sim.events}
            replanCount={sim.replanCount}
            runCount={sim.runCount}
            onExport={(format) => downloadDriveDataset(sim.exportDataset(), format, compactTimestamp(new Date()))}
            poseRef={sim.poseRef}
            tripRef={sim.tripRef}
          />
          <EditToolbar
            mode={mode}
            onModeChange={setMode}
            status={sim.status}
            hasGoal={sim.goal !== null}
            onPause={sim.pause}
            onResume={sim.resume}
            onCancel={sim.cancel}
          />
        </>
      )}
      <Suspense fallback={null}>
        {visited.has('experiments') && (
          <div className="absolute inset-0" hidden={view !== 'experiments'}>
            <ExperimentsView onComplete={setBrowserRun} onOpenAnalytics={() => openView('analytics')} />
          </div>
        )}
        {visited.has('analytics') && (
          <div className="absolute inset-0" hidden={view !== 'analytics'}>
            <AnalyticsView browserRun={browserRun} />
          </div>
        )}
      </Suspense>
    </main>
  )
}
