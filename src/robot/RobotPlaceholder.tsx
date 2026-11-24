import { useFrame } from '@react-three/fiber'
import { useMemo, useRef, type RefObject } from 'react'
import { CylinderGeometry, ExtrudeGeometry, Shape, type Group, type MeshStandardMaterial } from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { palette } from '../scene/palette'

/*
 * A small differential-drive AMR built from primitives.
 * Units are meters, authored at true size. Local +Z is the robot's forward direction; the
 * origin sits on the floor at the center of the wheel axle.
 *
 * Every point of the model stays within 0.245 m of the axle, i.e. inside the circle
 * inscribed in one 0.5 m grid cell, so turning in place on a cell center never reaches into
 * a neighbouring cell. The chamfered corners are what keep the footprint that tight.
 */

/** Footprint of an octagonal (corner-chamfered) part, in meters. */
interface Footprint {
  halfWidth: number // X
  halfLength: number // Z
  chamfer: number
}

const BUMPER: Footprint & { bottom: number; height: number } = {
  halfWidth: 0.175,
  halfLength: 0.215,
  chamfer: 0.065,
  bottom: 0.02,
  height: 0.045,
}
const CHASSIS: Footprint & { bottom: number; height: number; bevel: number } = {
  halfWidth: 0.16,
  halfLength: 0.2,
  chamfer: 0.06,
  bottom: 0.05,
  height: 0.1,
  bevel: 0.014,
}
const DECK: Footprint & { thickness: number } = { halfWidth: 0.115, halfLength: 0.15, chamfer: 0.04, thickness: 0.006 }
const chassisTopY = CHASSIS.bottom + CHASSIS.height

const WHEEL = { radius: 0.055, width: 0.032, offsetX: 0.198 }
const HUB = { radius: 0.03, width: 0.006 }
const ROUND_SEGMENTS = 24

// Front fascia: a dark sensor window across the flat front face.
const SENSOR_WINDOW = { width: 0.15, height: 0.034, depth: 0.006, y: 0.105 }
// Status light along the front edge of the deck; also marks the front from above.
const STATUS_LIGHT = { width: 0.13, height: 0.008, depth: 0.018, z: DECK.halfLength - 0.022 }
const STATUS_LIGHT_INTENSITY = 2.2

// LiDAR on a short mast, forward of the axle so the silhouette is front-heavy.
const LIDAR = { z: 0.07, mastRadius: 0.02, mastHeight: 0.035, radius: 0.045, height: 0.04 }
const LIDAR_EMITTER = { width: 0.024, height: 0.012, depth: 0.004 }
const LIDAR_SPIN_SPEED = 2.4 // rad/s
const lidarMastY = chassisTopY + DECK.thickness + LIDAR.mastHeight / 2
const lidarHeadY = chassisTopY + DECK.thickness + LIDAR.mastHeight + LIDAR.height / 2

const prefersReducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Octagon in the shape plane; after `rotateX(-π/2)` shape +y maps to world -Z. */
function octagon({ halfWidth: w, halfLength: l, chamfer: c }: Footprint, inset = 0) {
  const x = w - inset
  const y = l - inset
  const shape = new Shape()
  shape.moveTo(-x + c, -y)
  shape.lineTo(x - c, -y)
  shape.lineTo(x, -y + c)
  shape.lineTo(x, y - c)
  shape.lineTo(x - c, y)
  shape.lineTo(-x + c, y)
  shape.lineTo(-x, y - c)
  shape.lineTo(-x, -y + c)
  shape.closePath()
  return shape
}

/** A flat-topped octagonal slab from y = 0 to y = height, optionally with a chamfered top edge. */
function octagonSlab(footprint: Footprint, height: number, bevel = 0) {
  const geometry = new ExtrudeGeometry(octagon(footprint, bevel), {
    depth: height - bevel * 2,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
  })
  geometry.rotateX(-Math.PI / 2)
  geometry.translate(0, bevel, 0)
  return geometry
}

function buildGeometries() {
  const wheel = (radius: number, width: number, side: number, x: number) =>
    new CylinderGeometry(radius, radius, width, ROUND_SEGMENTS).rotateZ(Math.PI / 2).translate(side * x, WHEEL.radius, 0)
  const sides = [-1, 1]
  return {
    bumper: octagonSlab(BUMPER, BUMPER.height),
    chassis: octagonSlab(CHASSIS, CHASSIS.height, CHASSIS.bevel),
    deck: octagonSlab(DECK, DECK.thickness),
    // Both tyres (and both hubs) share one mesh each: same material, one draw call.
    tyres: mergeGeometries(sides.map((side) => wheel(WHEEL.radius, WHEEL.width, side, WHEEL.offsetX))),
    hubs: mergeGeometries(
      sides.map((side) => wheel(HUB.radius, HUB.width, side, WHEEL.offsetX + WHEEL.width / 2 + HUB.width / 2)),
    ),
  }
}

interface RobotPlaceholderProps {
  /** Read every frame: true while the robot is following an active route. */
  drivingRef: RefObject<boolean>
}

export function RobotPlaceholder({ drivingRef }: RobotPlaceholderProps) {
  const geometries = useMemo(() => buildGeometries(), [])
  const lidarRef = useRef<Group>(null)
  const lightRef = useRef<MeshStandardMaterial>(null)

  useFrame((_, delta) => {
    if (lidarRef.current && !prefersReducedMotion) {
      lidarRef.current.rotation.y += delta * LIDAR_SPIN_SPEED
    }
    const light = lightRef.current
    if (light) {
      // Mirrors the dashboard: accent only while a route is being driven.
      const color = drivingRef.current ? palette.accent : palette.robotLightOff
      light.color.set(color)
      light.emissive.set(color)
      light.emissiveIntensity = drivingRef.current ? STATUS_LIGHT_INTENSITY : 0
    }
  })

  return (
    <group>
      <mesh geometry={geometries.bumper} position-y={BUMPER.bottom}>
        <meshStandardMaterial color={palette.robotBumper} roughness={0.9} />
      </mesh>

      <mesh geometry={geometries.chassis} position-y={CHASSIS.bottom} castShadow receiveShadow>
        <meshStandardMaterial color={palette.robotBody} roughness={0.5} metalness={0.15} />
      </mesh>

      <mesh geometry={geometries.deck} position-y={chassisTopY}>
        <meshStandardMaterial color={palette.robotDeck} roughness={0.7} />
      </mesh>

      <mesh position={[0, SENSOR_WINDOW.y, CHASSIS.halfLength + SENSOR_WINDOW.depth / 2 - 0.002]}>
        <boxGeometry args={[SENSOR_WINDOW.width, SENSOR_WINDOW.height, SENSOR_WINDOW.depth]} />
        <meshStandardMaterial color={palette.robotSensor} roughness={0.2} metalness={0.5} />
      </mesh>

      <mesh position={[0, chassisTopY + DECK.thickness + STATUS_LIGHT.height / 2, STATUS_LIGHT.z]}>
        <boxGeometry args={[STATUS_LIGHT.width, STATUS_LIGHT.height, STATUS_LIGHT.depth]} />
        <meshStandardMaterial ref={lightRef} color={palette.robotLightOff} toneMapped={false} />
      </mesh>

      <mesh geometry={geometries.tyres} castShadow>
        <meshStandardMaterial color={palette.robotTyre} roughness={0.95} />
      </mesh>
      <mesh geometry={geometries.hubs}>
        <meshStandardMaterial color={palette.robotHub} roughness={0.4} metalness={0.5} />
      </mesh>

      <mesh position={[0, lidarMastY, LIDAR.z]}>
        <cylinderGeometry args={[LIDAR.mastRadius, LIDAR.mastRadius, LIDAR.mastHeight, ROUND_SEGMENTS]} />
        <meshStandardMaterial color={palette.robotSensor} roughness={0.5} metalness={0.2} />
      </mesh>
      <group ref={lidarRef} position={[0, lidarHeadY, LIDAR.z]}>
        <mesh castShadow>
          <cylinderGeometry args={[LIDAR.radius, LIDAR.radius, LIDAR.height, ROUND_SEGMENTS]} />
          <meshStandardMaterial color={palette.robotSensor} roughness={0.35} metalness={0.25} />
        </mesh>
        {/* Emitter window, visible as the head rotates */}
        <mesh position={[0, 0, LIDAR.radius]}>
          <boxGeometry args={[LIDAR_EMITTER.width, LIDAR_EMITTER.height, LIDAR_EMITTER.depth]} />
          <meshStandardMaterial color={palette.robotEmitter} roughness={0.3} />
        </mesh>
      </group>
    </group>
  )
}
