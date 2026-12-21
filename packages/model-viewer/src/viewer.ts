import { LoadingManager } from "three"

import { loadModel } from "./load.js"
import { createStage } from "./scene.js"

const byId = (id: string) => document.getElementById(id)!
const canvas = document.querySelector("canvas")!

async function open() {
  const manager = new LoadingManager()
  manager.onError = () => {
    if (byId("failure").hidden) byId("missing").hidden = false
  }
  const model = await loadModel(document.body.dataset.format!, manager)
  manager.onLoad = createStage(canvas, model)
  byId("loading").hidden = true
}

function fail(message: string) {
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
