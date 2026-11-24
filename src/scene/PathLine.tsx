import { Line } from '@react-three/drei'
import { useMemo } from 'react'
import { cellToWorld, GRID, type GridCell } from '../map/coordinates'
import { palette } from './palette'

const LINE_Y = 0.012 // above grid lines and the goal marker
const LINE_WIDTH = 2.5 // px
const LINE_OPACITY = 0.85

interface PathLineProps {
  path: readonly GridCell[] | null
  /** Index of the waypoint the robot is driving toward; segments before it are hidden. */
  progress: number
}

/** The planned A* route still ahead of the robot, drawn on the floor through cell centers. */
export function PathLine({ path, progress }: PathLineProps) {
  const points = useMemo(() => {
    if (!path) return []
    return path
      .slice(Math.max(progress - 1, 0))
      .map((cell) => {
        const { x, z } = cellToWorld(GRID, cell)
        return [x, LINE_Y, z] as [number, number, number]
      })
  }, [path, progress])

  if (points.length < 2) return null

  return (
    <Line
      points={points}
      color={palette.path}
      lineWidth={LINE_WIDTH}
      transparent
      opacity={LINE_OPACITY}
      depthWrite={false}
      toneMapped={false}
    />
  )
}
