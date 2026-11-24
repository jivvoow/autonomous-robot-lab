import { useThree, type ThreeEvent } from '@react-three/fiber'
import { useCallback, useEffect } from 'react'

/** Pointer travel (px) between press and release above which a click counts as a camera drag. */
export const CLICK_DRAG_THRESHOLD_PX = 6

export function isDragRelease(event: ThreeEvent<MouseEvent>): boolean {
  return event.delta > CLICK_DRAG_THRESHOLD_PX
}

/** Hover feedback is only meaningful for devices that hover (not touch). */
export function isHoverPointer(event: ThreeEvent<PointerEvent>): boolean {
  return event.nativeEvent.pointerType !== 'touch'
}

/** Sets the canvas cursor; resets it when the calling component unmounts. */
export function useCanvasCursor() {
  // Read the canvas through get() at call time: it is a DOM node owned by the renderer.
  const get = useThree((state) => state.get)

  const setCursor = useCallback(
    (cursor: 'pointer' | '') => {
      get().gl.domElement.style.cursor = cursor
    },
    [get],
  )

  useEffect(() => () => setCursor(''), [setCursor])

  return setCursor
}
