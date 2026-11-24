import { Line } from '@react-three/drei'
import { useMemo } from 'react'
import { cellToWorld, GRID, type GridCell } from '../map/coordinates'
import { palette } from './palette'

const LINE_Y = 0.012 // above grid lines and the goal marker
const LINE_WIDTH = 2.5 // px
const LINE_OPACITY = 0.8
// Dashed so the planned route reads as "intended", distinct from the solid goal marker and
// the grid lines. Lengths are in meters along the route.
const DASH_SIZE = 0.14
const GAP_SIZE = 0.08

interface PathLineProps {
  path: readonly GridCell[] | null
  /** Index of the waypoint the robot is driving toward; segments before it are hidden. */
  progress: number
}

/** The planned A* route still ahead of the robot, drawn on the floor through cell centers. */
export function PathLine({ path, progress }: PathLineProps) {
  const { points, dashOffset } = useMemo(() => {
    if (!path) return { points: [], dashOffset: 0 }
    const world = path.map((cell) => cellToWorld(GRID, cell))
    const start = Math.max(progress - 1, 0)
    // Offsetting by the hidden length keeps the dashes fixed on the floor as segments drop off.
    let hiddenLength = 0
    for (let i = 1; i <= start; i++) {
      hiddenLength += Math.hypot(world[i].x - world[i - 1].x, world[i].z - world[i - 1].z)
    }
    return {
      points: world.slice(start).map(({ x, z }) => [x, LINE_Y, z] as [number, number, number]),
      dashOffset: hiddenLength,
    }
  }, [path, progress])

  if (points.length < 2) return null

  return (
    <Line
      points={points}
      color={palette.path}
      lineWidth={LINE_WIDTH}
      dashed
      dashSize={DASH_SIZE}
      gapSize={GAP_SIZE}
      dashOffset={dashOffset}
      transparent
      opacity={LINE_OPACITY}
      depthWrite={false}
      toneMapped={false}
    />
  )
}
