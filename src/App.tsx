import { useMemo, useState } from 'react'
import type { GridCell } from './map/coordinates'
import { listObstacles } from './map/gridMap'
import { RobotController } from './robot/RobotController'
import { SimulationCanvas } from './scene/SimulationCanvas'
import type { EditMode } from './simulation/types'
import { useSimulation } from './simulation/useSimulation'
import { EditToolbar } from './ui/EditToolbar'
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
          />
        </SimulationCanvas>
      </div>
      <TopBar />
      <EditToolbar mode={mode} onModeChange={setMode} status={sim.status} />
    </main>
  )
}
