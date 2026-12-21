import {
  type Object3D,
  ACESFilmicToneMapping,
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  WebGLRenderer
} from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js"

import { centered } from "./model.js"

export function createStage(canvas: HTMLCanvasElement, model: Object3D) {
  const scene = new Scene()
  const camera = new PerspectiveCamera(35, 1, 0.001, 100)
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.toneMapping = ACESFilmicToneMapping
  addStudioLights(scene, renderer)
  scene.add(centered(model))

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
    camera.position.set(0.65, 0.38, 1).setLength(fitDistance)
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

function distanceToFit(camera: PerspectiveCamera) {
  const vertical = MathUtils.degToRad(camera.fov / 2)
  const horizontal = Math.atan(Math.tan(vertical) * camera.aspect)
  const padding = 1.15
  return padding / Math.sin(Math.min(vertical, horizontal))
}

function addStudioLights(scene: Scene, renderer: WebGLRenderer) {
  const room = new RoomEnvironment()
  const generator = new PMREMGenerator(renderer)
  scene.environment = generator.fromScene(room, 0.04).texture
  scene.environmentIntensity = 0.65
  room.dispose()
  generator.dispose()

  const key = new DirectionalLight(0xfff4e7, 2)
  key.position.set(4, 6, 3)
  const rim = new DirectionalLight(0xd8e7ff, 1.5)
  rim.position.set(-4, 2, -3)
  scene.add(key, rim, new HemisphereLight(0xf5f8ff, 0x8989a2, 1))
}
