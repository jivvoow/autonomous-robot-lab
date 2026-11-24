import type { ThreeEvent } from '@react-three/fiber'
import { useMemo, useState } from 'react'
import { Color } from 'three'
import { cellToWorld, GRID, gridSize, isSameCell, worldToCell, type GridCell } from '../map/coordinates'
import { palette } from './palette'
import { isDragRelease, isHoverPointer, useCanvasCursor } from './pointer'

// Small vertical offsets above the floor plane (y = 0) to avoid z-fighting.
const LINE_Y = 0.002
const HOVER_Y = 0.003
const PICK_Y = 0.004
const HOVER_INSET = 0.02 // m, keeps the highlight off the grid lines
const HOVER_OPACITY = 0.1

const { width: GRID_WIDTH, depth: GRID_DEPTH } = gridSize(GRID)

/** X (or Z) of the edge line before column (or row) `index`; index may equal cols/rows. */
function edgeX(index: number) {
  return cellToWorld(GRID, { col: index, row: 0 }).x - GRID.cellSize / 2
}
function edgeZ(index: number) {
  return cellToWorld(GRID, { col: 0, row: index }).z - GRID.cellSize / 2
}

/** All grid lines in one vertex-colored buffer so cells and border are a single draw call. */
function buildGridLines() {
  const positions: number[] = []
  const colors: number[] = []
  const inner = new Color(palette.gridLine)
  const border = new Color(palette.gridBorder)
  const minX = edgeX(0)
  const maxX = edgeX(GRID.cols)
  const minZ = edgeZ(0)
  const maxZ = edgeZ(GRID.rows)

  const push = (x1: number, z1: number, x2: number, z2: number, color: Color) => {
    positions.push(x1, LINE_Y, z1, x2, LINE_Y, z2)
    colors.push(color.r, color.g, color.b, color.r, color.g, color.b)
  }

  for (let col = 0; col <= GRID.cols; col++) {
    const isBorder = col === 0 || col === GRID.cols
    push(edgeX(col), minZ, edgeX(col), maxZ, isBorder ? border : inner)
  }
  for (let row = 0; row <= GRID.rows; row++) {
    const isBorder = row === 0 || row === GRID.rows
    push(minX, edgeZ(row), maxX, edgeZ(row), isBorder ? border : inner)
  }

  return { positions: new Float32Array(positions), colors: new Float32Array(colors) }
}

interface FloorGridProps {
  onCellClick: (cell: GridCell) => void
}

/** Grid lines over the floor, plus the invisible picking surface and hover highlight. */
export function FloorGrid({ onCellClick }: FloorGridProps) {
  const lines = useMemo(() => buildGridLines(), [])
  const [hovered, setHovered] = useState<GridCell | null>(null)
  const setCursor = useCanvasCursor()

  const cellAt = (event: ThreeEvent<PointerEvent | MouseEvent>) =>
    worldToCell(GRID, { x: event.point.x, z: event.point.z })

  const handlePointerMove = (event: ThreeEvent<PointerEvent>) => {
    event.stopPropagation()
    if (!isHoverPointer(event)) return
    const cell = cellAt(event)
    setHovered((prev) => (prev && cell && isSameCell(prev, cell) ? prev : cell))
    setCursor(cell ? 'pointer' : '')
  }

  const handlePointerOut = () => {
    setHovered(null)
    setCursor('')
  }

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation()
    if (isDragRelease(event)) return
    const cell = cellAt(event)
    if (cell) onCellClick(cell)
  }

  const hoveredPos = hovered ? cellToWorld(GRID, hovered) : null

  return (
    <group>
      <lineSegments>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[lines.positions, 3]} />
          <bufferAttribute attach="attributes-color" args={[lines.colors, 3]} />
        </bufferGeometry>
        <lineBasicMaterial vertexColors />
      </lineSegments>

      {/* Kept mounted and toggled so hovering doesn't recreate GPU resources */}
      <mesh
        visible={hoveredPos !== null}
        position={[hoveredPos?.x ?? 0, HOVER_Y, hoveredPos?.z ?? 0]}
        rotation-x={-Math.PI / 2}
      >
        <planeGeometry args={[GRID.cellSize - HOVER_INSET * 2, GRID.cellSize - HOVER_INSET * 2]} />
        <meshBasicMaterial
          color={palette.accent}
          transparent
          opacity={HOVER_OPACITY}
          depthWrite={false}
        />
      </mesh>

      {/* Writes neither color nor depth: a pure raycast target */}
      <mesh
        position-y={PICK_Y}
        rotation-x={-Math.PI / 2}
        onPointerMove={handlePointerMove}
        onPointerOut={handlePointerOut}
        onClick={handleClick}
      >
        <planeGeometry args={[GRID_WIDTH, GRID_DEPTH]} />
        <meshBasicMaterial colorWrite={false} depthWrite={false} />
      </mesh>
    </group>
  )
}
