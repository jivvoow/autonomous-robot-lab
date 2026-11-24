import { useFrame } from '@react-three/fiber'
import { useRef } from 'react'
import type { Group } from 'three'
import { palette } from '../scene/palette'

/*
 * Placeholder for a small differential-drive mobile robot, built from primitives.
 * Units are meters. Local +Z is the robot's forward direction; the origin sits on
 * the floor at the center of the wheel axle.
 */
const BODY = { width: 0.56, height: 0.2, length: 0.72, clearance: 0.07 }
const WHEEL = { radius: 0.11, width: 0.06 }
const LIDAR_SPIN_SPEED = 2.4 // rad/s
// The model is authored at ~0.7 m across; scaled so its footprint (~0.42 x 0.43 m) fits one 0.5 m grid cell.
const MODEL_SCALE = 0.6

const bodyCenterY = BODY.clearance + BODY.height / 2
const bodyTopY = BODY.clearance + BODY.height
const wheelOffsetX = BODY.width / 2 + WHEEL.width / 2 + 0.01

const prefersReducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function RobotPlaceholder() {
  const lidarRef = useRef<Group>(null)

  useFrame((_, delta) => {
    if (lidarRef.current && !prefersReducedMotion) {
      lidarRef.current.rotation.y += delta * LIDAR_SPIN_SPEED
    }
  })

  return (
    <group scale={MODEL_SCALE}>
      {/* Chassis */}
      <mesh position-y={bodyCenterY} castShadow receiveShadow>
        <boxGeometry args={[BODY.width, BODY.height, BODY.length]} />
        <meshStandardMaterial color={palette.robotBody} roughness={0.45} metalness={0.2} />
      </mesh>

      {/* Top deck */}
      <mesh position-y={bodyTopY + 0.01} castShadow>
        <boxGeometry args={[BODY.width - 0.06, 0.02, BODY.length - 0.06]} />
        <meshStandardMaterial color={palette.robotDeck} roughness={0.7} />
      </mesh>

      {/* Front status strip — marks the heading direction */}
      <mesh position={[0, bodyCenterY + 0.03, BODY.length / 2 + 0.002]}>
        <boxGeometry args={[BODY.width * 0.6, 0.025, 0.004]} />
        <meshStandardMaterial
          color={palette.accent}
          emissive={palette.accent}
          emissiveIntensity={2}
          toneMapped={false}
        />
      </mesh>

      {/* Drive wheels */}
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          position={[side * wheelOffsetX, WHEEL.radius, 0]}
          rotation-z={Math.PI / 2}
          castShadow
        >
          <cylinderGeometry args={[WHEEL.radius, WHEEL.radius, WHEEL.width, 32]} />
          <meshStandardMaterial color={palette.robotWheel} roughness={0.9} />
        </mesh>
      ))}

      {/* Front and rear casters */}
      {[-1, 1].map((end) => (
        <mesh key={end} position={[0, 0.035, end * (BODY.length / 2 - 0.08)]} castShadow>
          <sphereGeometry args={[0.035, 16, 16]} />
          <meshStandardMaterial color={palette.robotWheel} roughness={0.6} />
        </mesh>
      ))}

      {/* LiDAR unit */}
      <group position={[0, bodyTopY + 0.02, 0.12]}>
        <mesh position-y={0.025} castShadow>
          <cylinderGeometry args={[0.07, 0.08, 0.05, 32]} />
          <meshStandardMaterial color={palette.robotSensor} roughness={0.5} metalness={0.4} />
        </mesh>
        <group ref={lidarRef} position-y={0.075}>
          <mesh castShadow>
            <cylinderGeometry args={[0.06, 0.06, 0.05, 32]} />
            <meshStandardMaterial color={palette.robotDeck} roughness={0.3} metalness={0.6} />
          </mesh>
          {/* Emitter window, visible as it rotates */}
          <mesh position={[0, 0, 0.061]}>
            <boxGeometry args={[0.03, 0.012, 0.004]} />
            <meshStandardMaterial
              color={palette.accent}
              emissive={palette.accent}
              emissiveIntensity={2}
              toneMapped={false}
            />
          </mesh>
        </group>
      </group>
    </group>
  )
}
