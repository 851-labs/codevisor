import { LoadingManager } from "three"

import { loadModel } from "../../../../../../packages/model-viewer/src/load.ts"
import { createStage } from "../../../../../../packages/model-viewer/src/scene.ts"
import { frameSize, markupBounds } from "./markup.mjs"
import { resolveAsset } from "./resources.mjs"

const canvas = document.querySelector("canvas")
const chunks = []
let state = "loading"
let draw
let markup

function append(encoded) {
  if (state !== "loading") return "invalid"
  const text = atob(encoded)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i)
  chunks.push(bytes)
  return "accepted"
}

function warn() {
  document.getElementById("missing").hidden = false
}

async function open(format) {
  const manager = new LoadingManager()
  const primary = "/asset/model." + format
  const source = URL.createObjectURL(new Blob(chunks))
  chunks.length = 0
  const embedded = new Set()
  const allocate = URL.createObjectURL.bind(URL)
  URL.createObjectURL = (blob) => {
    const url = allocate(blob)
    embedded.add(url)
    return url
  }
  manager.setURLModifier((url) => resolveAsset(url, primary, source, warn, embedded))
  manager.onError = warn
  try {
    const model = await loadModel(format, manager)
    if (state !== "opening") return
    draw = createStage(canvas, model)
    manager.onLoad = draw
    document.getElementById("loading").hidden = true
    state = "ready"
  } finally {
    URL.createObjectURL = allocate
    URL.revokeObjectURL(source)
  }
}

function start(format) {
  if (state !== "loading") return "invalid"
  state = "opening"
  open(format).catch((error) => {
    state = "invalid"
    if (error?.message?.includes("WebGL")) state = "graphics"
    if (error?.message?.includes("DRACO")) state = "compression"
  })
  return state
}

function showMarks(width, height, png) {
  const bounds = markupBounds(width, height)
  if (state !== "ready" || !bounds) return "invalid"
  const layer = document.getElementById("marks")
  markup = { width, height }
  Object.assign(canvas.style, bounds)
  if (png) layer.src = "data:image/png;base64," + png
  else layer.removeAttribute("src")
  layer.hidden = !png
  return "accepted"
}

function clearMarks() {
  const layer = document.getElementById("marks")
  layer.hidden = true
  layer.removeAttribute("src")
  markup = undefined
  canvas.style.width = ""
  canvas.style.height = ""
  return "cleared"
}

function capture() {
  if (state !== "ready" || !canvas.width || !canvas.height) return ""
  const output = document.createElement("canvas")
  Object.assign(output, frameSize(canvas.width, canvas.height, markup))
  const context = output.getContext("2d")
  if (!context) return ""
  const dark = matchMedia("(prefers-color-scheme: dark)").matches
  context.save()
  context.scale(output.width, output.height)
  const gradient = context.createRadialGradient(0.5, 0.5, 0, 0.5, 0.5, Math.SQRT1_2)
  gradient.addColorStop(0, dark ? "#303339" : "#fff")
  gradient.addColorStop(1, dark ? "#191a1d" : "#e8eaed")
  context.fillStyle = gradient
  context.fillRect(0, 0, 1, 1)
  context.restore()
  draw()
  context.drawImage(canvas, 0, 0, output.width, output.height)
  return output.toDataURL("image/png")
}

canvas.addEventListener("webglcontextlost", () => {
  state = "graphics"
  const notice = document.getElementById("loading")
  notice.textContent = "The graphics context was lost. Reopen the file to try again."
  notice.hidden = false
})
globalThis.modelPreview = Object.freeze({
  append,
  start,
  capture,
  showMarks,
  clearMarks,
  status: () => state
})
