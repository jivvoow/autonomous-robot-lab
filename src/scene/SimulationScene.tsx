import type { ComponentProps } from 'react'
import { RobotController } from '../robot/RobotController'
import { ObservationWindow } from './ObservationWindow'
import { SimulationCanvas } from './SimulationCanvas'

export interface SimulationSceneProps {
  canvas: Omit<ComponentProps<typeof SimulationCanvas>, 'children'>
  robot: ComponentProps<typeof RobotController>
  /** Outlines the cells the learned policy observes around the robot (policy planner only). */
  showObservationWindow: boolean
}

/**
 * Everything that needs Three.js / React Three Fiber, behind one module boundary so App can
 * load it as a separate chunk: the UI shell paints first, the 3D scene follows.
 */
export default function SimulationScene({ canvas, robot, showObservationWindow }: SimulationSceneProps) {
  return (
    <SimulationCanvas {...canvas}>
      <RobotController {...robot} />
      {/* After the controller, so its frame callback reads this frame's pose */}
      {showObservationWindow && <ObservationWindow poseRef={robot.poseRef} />}
    </SimulationCanvas>
  )
}
