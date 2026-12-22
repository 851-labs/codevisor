import { PerspectiveCamera } from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { expect, it } from "vitest"

import { bindTrackpadZoom, topDownThumbnailPixels } from "./scene.js"

it("rejects incomplete and transparent thumbnail frames and returns visible pixels top-down", () => {
  const black = [0, 0, 0, 255]
  const orange = [245, 149, 30, 255]
  expect(topDownThumbnailPixels(new Uint8Array(black), 480, 360)).toBeNull()
  expect(topDownThumbnailPixels(new Uint8Array(8), 1, 2)).toBeNull()
  expect(topDownThumbnailPixels(new Uint8Array([...black, ...orange]), 1, 2)).toEqual(
    new Uint8ClampedArray([...orange, ...black])
  )
})

it("zooms by the total WebKit pinch scale and starts each gesture from the current view", () => {
  const canvas = new EventTarget()
  const camera = new PerspectiveCamera()
  camera.position.z = 8
  const controls = new OrbitControls(camera)
  bindTrackpadZoom(canvas, controls)

  const pinch = (scale: number) => {
    const event = Object.assign(new Event("gesturechange", { cancelable: true }), { scale })
    canvas.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  }
  canvas.dispatchEvent(new Event("gesturestart"))
  pinch(1.5)
  pinch(2)
  expect(controls.getDistance()).toBeCloseTo(4)

  canvas.dispatchEvent(new Event("gesturestart"))
  pinch(0.5)
  expect(controls.getDistance()).toBeCloseTo(8)
})
