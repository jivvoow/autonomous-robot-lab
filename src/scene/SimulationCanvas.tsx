import { Canvas } from '@react-three/fiber'
import { RobotPlaceholder } from '../robot/RobotPlaceholder'
import { palette } from './palette'

/**
 * Root of the 3D view. Owns the renderer, camera, lighting and static environment.
 * Robot, map and path visuals are mounted as children of this scene.
 */
export function SimulationCanvas() {
  return (
    <Canvas
      shadows="percentage"
      dpr={[1, 2]}
      camera={{ position: [3.8, 3, 3.8], fov: 38, near: 0.1, far: 100 }}
    >
      <color attach="background" args={[palette.background]} />
      <fog attach="fog" args={[palette.background, 7, 18]} />

      <hemisphereLight args={['#b9c7d6', '#05070a', 0.6]} />
      <directionalLight
        position={[-4, 8, 5]}
        intensity={2.2}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-6}
        shadow-camera-right={6}
        shadow-camera-top={6}
        shadow-camera-bottom={-6}
        shadow-bias={-0.0005}
      />
      {/* Cool rim light to separate the robot from the dark background */}
      <directionalLight position={[5, 3, -4]} intensity={0.8} color="#7fb8ff" />

      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[60, 60]} />
        <meshStandardMaterial color={palette.floor} roughness={0.95} metalness={0} />
      </mesh>

      <RobotPlaceholder />
    </Canvas>
  )
}
