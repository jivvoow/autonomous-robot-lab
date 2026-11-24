import type { ComponentProps } from 'react'
import { RobotController } from '../robot/RobotController'
import { SimulationCanvas } from './SimulationCanvas'

export interface SimulationSceneProps {
  canvas: Omit<ComponentProps<typeof SimulationCanvas>, 'children'>
  robot: ComponentProps<typeof RobotController>
}

/**
 * Everything that needs Three.js / React Three Fiber, behind one module boundary so App can
 * load it as a separate chunk: the UI shell paints first, the 3D scene follows.
 */
export default function SimulationScene({ canvas, robot }: SimulationSceneProps) {
  return (
    <SimulationCanvas {...canvas}>
      <RobotController {...robot} />
    </SimulationCanvas>
  )
}
