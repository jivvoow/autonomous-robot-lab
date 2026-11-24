import { useCallback, useMemo, useRef, useState } from 'react'
import { cellToWorld, GRID, isSameCell, worldToCell, type GridCell } from './map/coordinates'
import { createGridMap, isBlocked, listObstacles, toggleObstacle } from './map/gridMap'
import { RobotController } from './robot/RobotController'
import { SimulationCanvas } from './scene/SimulationCanvas'
import type { Pose } from './simulation/motion'
import type { DriveStatus, EditMode } from './simulation/types'
import { EditToolbar } from './ui/EditToolbar'
import { TopBar } from './ui/TopBar'

const ROBOT_START_CELL: GridCell = { col: 9, row: 10 }

function createStartPose(): Pose {
  return { ...cellToWorld(GRID, ROBOT_START_CELL), heading: 0 }
}

export default function App() {
  const [map, setMap] = useState(() => createGridMap(GRID))
  const [goal, setGoal] = useState<GridCell | null>(null)
  const [mode, setMode] = useState<EditMode>('goal')
  const [status, setStatus] = useState<DriveStatus>('idle')
  // Pose changes every frame, so it lives in a ref instead of React state.
  const poseRef = useRef<Pose>(createStartPose())

  const obstacles = useMemo(() => listObstacles(map), [map])

  const handleCellClick = useCallback(
    (cell: GridCell) => {
      if (mode === 'goal') {
        if (!isBlocked(map, cell)) setGoal(cell)
        return
      }
      const robotCell = worldToCell(GRID, poseRef.current)
      const occupied = (robotCell && isSameCell(robotCell, cell)) || (goal && isSameCell(goal, cell))
      if (!occupied) setMap((current) => toggleObstacle(current, cell))
    },
    [mode, map, goal],
  )

  return (
    <main className="relative h-full w-full overflow-hidden bg-base">
      <div className="absolute inset-0">
        <SimulationCanvas obstacles={obstacles} goal={goal} onCellClick={handleCellClick}>
          <RobotController map={map} goal={goal} poseRef={poseRef} onStatusChange={setStatus} />
        </SimulationCanvas>
      </div>
      <TopBar />
      <EditToolbar mode={mode} onModeChange={setMode} status={status} />
    </main>
  )
}
