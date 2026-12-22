import {
  type Object3D,
  ACESFilmicToneMapping,
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  SRGBColorSpace,
  WebGLRenderer,
  WebGLRenderTarget
} from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js"

import { centered } from "./model.js"

function studio(canvas: HTMLCanvasElement, model: Object3D) {
  const scene = new Scene()
  const camera = new PerspectiveCamera(35, 1, 0.001, 100)
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.toneMapping = ACESFilmicToneMapping
  addStudioLights(scene)
  scene.add(centered(model))
  return { scene, camera, renderer }
}

export function renderThumbnail(canvas: HTMLCanvasElement, model: Object3D) {
  const { scene, camera, renderer } = studio(canvas, model)
  const target = new WebGLRenderTarget(480, 360, { samples: 4, colorSpace: SRGBColorSpace })
  try {
    const fill = new HemisphereLight(0xffffff, 0xd8e0f3, 1.25)
    fill.position.set(0, 1, 2)
    scene.add(fill)
    renderer.setRenderTarget(target)
    camera.aspect = target.width / target.height
    camera.updateProjectionMatrix()
    frameModel(camera, distanceToFit(camera, 1))
    renderer.render(scene, camera)
    const { width, height } = target
    const pixels = new Uint8Array(width * height * 4)
    renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels)
    const image = topDownThumbnailPixels(pixels, width, height)
    if (!image) return null
    const output = document.createElement("canvas")
    output.width = width
    output.height = height
    const context = output.getContext("2d")
    if (!context) return null
    context.putImageData(new ImageData(image, width, height), 0, 0)
    return output.toDataURL("image/png")
  } finally {
    target.dispose()
    renderer.dispose()
  }
}

export function topDownThumbnailPixels(pixels: Uint8Array, width: number, height: number) {
  const stride = width * 4
  if (pixels.length !== stride * height || !pixels.some((value, i) => i % 4 === 3 && value > 0)) {
    return null
  }
  const image = new Uint8ClampedArray(pixels.length)
  for (let y = 0; y < height; y++) {
    image.set(pixels.subarray(y * stride, (y + 1) * stride), (height - y - 1) * stride)
  }
  return image
}

function frameModel(camera: PerspectiveCamera, distance: number) {
  camera.position.set(0.65, 0.38, 1).setLength(distance)
  camera.lookAt(0, 0, 0)
}

export function createStage(canvas: HTMLCanvasElement, model: Object3D) {
  const { scene, camera, renderer } = studio(canvas, model)
  addReflections(scene, renderer)
  const controls = new OrbitControls(camera, canvas)
  controls.minDistance = 0.04
  controls.maxDistance = 40
  if (navigator.maxTouchPoints === 0) bindTrackpadZoom(canvas, controls)
  canvas.addEventListener("dblclick", frame)
  const render = () => renderer.render(scene, camera)
  controls.addEventListener("change", render)

  let fitDistance = 0
  function frame() {
    controls.target.set(0, 0, 0)
    frameModel(camera, fitDistance)
    controls.update()
    render()
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = canvas
    if (!width || !height) return
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    const previous = fitDistance
    fitDistance = distanceToFit(camera)
    if (!previous) return frame()
    camera.position
      .sub(controls.target)
      .multiplyScalar(fitDistance / previous)
      .add(controls.target)
    controls.update()
    render()
  }

  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()
  return render
}

export function bindTrackpadZoom(canvas: EventTarget, controls: OrbitControls) {
  let previousScale = 1
  canvas.addEventListener("gesturestart", (event) => {
    event.preventDefault()
    previousScale = 1
  })
  canvas.addEventListener("gesturechange", (event) => {
    event.preventDefault()
    if (!("scale" in event) || typeof event.scale !== "number" || event.scale <= 0) return
    controls.dollyIn(previousScale / event.scale)
    previousScale = event.scale
  })
}

function distanceToFit(camera: PerspectiveCamera, padding = 1.15) {
  const vertical = MathUtils.degToRad(camera.fov / 2)
  const horizontal = Math.atan(Math.tan(vertical) * camera.aspect)
  return padding / Math.sin(Math.min(vertical, horizontal))
}

function addReflections(scene: Scene, renderer: WebGLRenderer) {
  const room = new RoomEnvironment()
  const generator = new PMREMGenerator(renderer)
  scene.environment = generator.fromScene(room, 0.04).texture
  scene.environmentIntensity = 0.65
  room.dispose()
  generator.dispose()
}

function addStudioLights(scene: Scene) {
  const key = new DirectionalLight(0xfff4e7, 2)
  key.position.set(4, 6, 3)
  const rim = new DirectionalLight(0xd8e7ff, 1.5)
  rim.position.set(-4, 2, -3)
  scene.add(key, rim, new HemisphereLight(0xf5f8ff, 0x8989a2, 1))
}
