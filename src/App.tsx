import { useMemo, useState } from 'react'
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

export default function App() {
  const sim = useSimulation()
  const [mode, setMode] = useState<EditMode>('goal')

  const obstacles = useMemo(() => listObstacles(sim.map), [sim.map])

  const handleCellClick = (cell: GridCell) => {
    if (mode === 'goal') sim.setGoalAt(cell)
    else sim.toggleObstacleAt(cell)
  }

  return (
    <main className="relative h-full w-full overflow-hidden bg-base">
      <div className="absolute inset-0">
        <SimulationCanvas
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
      <TopBar />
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
    </main>
  )
}
