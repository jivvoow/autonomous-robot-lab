import { lazy, Suspense, useEffect, useMemo, useState, type ComponentType } from 'react'
import type { ExperimentData } from './benchmark/analytics'
import type { GridCell } from './map/coordinates'
import { listObstacles } from './map/gridMap'
import type { SimulationSceneProps } from './scene/SimulationScene'
import type { EditMode } from './simulation/types'
import { compactTimestamp, useSimulation } from './simulation/useSimulation'
import { downloadDriveDataset } from './ui/download'
import { EditToolbar } from './ui/EditToolbar'
import { TelemetryPanel } from './ui/TelemetryPanel'
import { TopBar } from './ui/TopBar'
import type { AppView } from './ui/views'

// Three.js / React Three Fiber live in their own chunk so the UI shell renders before the 3D scene.
// index.html preloads the chunk (see vite.config.ts) and the import starts with this module.
// It is loaded with plain state instead of React.lazy + Suspense: React throttles revealing
// resolved Suspense content (up to ~300 ms), which delayed the first 3D frame by ~170 ms.
let SimulationScene: ComponentType<SimulationSceneProps> | null = null
const simulationSceneLoaded = import('./scene/SimulationScene').then((module) => {
  SimulationScene = module.default
})

/** True once the 3D scene module has loaded. */
function useSimulationSceneLoaded(): boolean {
  const [loaded, setLoaded] = useState(SimulationScene !== null)
  useEffect(() => {
    let mounted = true
    simulationSceneLoaded.then(
      () => mounted && setLoaded(true),
      (error: unknown) => console.error('Failed to load the 3D scene', error),
    )
    return () => {
      mounted = false
    }
  }, [])
  return loaded
}
// Experiments and Analytics are separate chunks, loaded the first time they are opened.
const ExperimentsView = lazy(() =>
  import('./ui/experiments/ExperimentsView').then((m) => ({ default: m.ExperimentsView })),
)
const AnalyticsView = lazy(() =>
  import('./ui/analytics/AnalyticsView').then((m) => ({ default: m.AnalyticsView })),
)

export default function App() {
  const sim = useSimulation()
  const sceneLoaded = useSimulationSceneLoaded()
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

  const canvasProps: SimulationSceneProps['canvas'] = {
    active: simulationActive,
    obstacles,
    goal: sim.goal,
    goalReachable: sim.status !== 'unreachable',
    path: sim.path,
    pathProgress: sim.progress,
    onCellClick: handleCellClick,
  }
  const robotProps: SimulationSceneProps['robot'] = {
    path: sim.path,
    poseRef: sim.poseRef,
    tripRef: sim.tripRef,
    paused: sim.status === 'paused',
    onProgress: sim.reportProgress,
    onComplete: sim.reportRouteComplete,
    onFrame: sim.reportFrame,
  }

  return (
    <main className="relative h-full w-full overflow-hidden bg-base">
      <div className="absolute inset-0" hidden={!simulationActive}>
        {sceneLoaded && SimulationScene && <SimulationScene
            canvas={canvasProps}
            robot={robotProps}
            showObservationWindow={sim.planner === 'mlp_policy'}
          />}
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
            planner={sim.planner}
            policyStatus={sim.policyStatus}
            onSelectPlanner={sim.selectPlanner}
          />
          <EditToolbar
            mode={mode}
            onModeChange={setMode}
            status={sim.status}
            hasGoal={sim.goal !== null}
            obstacleCount={obstacles.length}
            onClearObstacles={sim.clearObstacles}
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
