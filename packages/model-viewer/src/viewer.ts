import { LoadingManager } from "three"

import { loadModel } from "./load.js"
import { createStage, renderThumbnail } from "./scene.js"

const byId = (id: string) => document.getElementById(id)!
const canvas = document.querySelector("canvas")!

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: { modelThumbnail?: { postMessage: (png: string | null) => void } }
    }
  }
}

const bridge = window.webkit?.messageHandlers?.modelThumbnail
const sendThumbnail = bridge?.postMessage.bind(bridge)

async function open() {
  const manager = new LoadingManager()
  manager.onError = () => {
    if (byId("failure").hidden) byId("missing").hidden = false
  }
  const format = document.body.dataset.format!
  if (sendThumbnail) {
    const ready = Promise.withResolvers<void>()
    manager.onLoad = ready.resolve
    manager.itemStart("thumbnail")
    const model = await loadModel(format, manager)
    manager.itemEnd("thumbnail")
    await ready.promise
    sendThumbnail(renderThumbnail(canvas, model))
    return
  }
  const model = await loadModel(format, manager)
  manager.onLoad = createStage(canvas, model)
  byId("loading").hidden = true
}

function fail(message: string) {
  if (sendThumbnail) return sendThumbnail(null)
  byId("loading").hidden = true
  byId("missing").hidden = true
  byId("failure").hidden = false
  byId("reason").textContent = message
}

canvas.addEventListener("webglcontextlost", () =>
  fail("The graphics context was lost. Try reloading the model.")
)
byId("retry").addEventListener("click", () => location.reload())
open().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : ""
  if (message.includes("WebGL")) fail("WebGL is unavailable on this device.")
  else if (message.includes("DRACO")) fail("Draco-compressed models are not supported.")
  else fail("Check that the model is valid and its supporting files are in the same folder.")
})
