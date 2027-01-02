import { LoadingManager } from "three"

import { loadModel } from "./load.js"
import { createStage, renderThumbnail } from "./scene.js"

const byId = (id: string) => document.getElementById(id)!
const canvas = document.querySelector("canvas")!

declare global {
  interface Window {
    captureModel?: (maximumSide: number) => string | null
    sendModel?: (maximumSide: number) => void
    webkit?: {
      messageHandlers?: {
        modelThumbnail?: { postMessage: (png: string | null) => void }
        modelReady?: { postMessage: (ready: boolean) => void }
      }
    }
  }
}

const bridge = window.webkit?.messageHandlers?.modelThumbnail
const sendThumbnail = bridge?.postMessage.bind(bridge)
const markup = window.webkit?.messageHandlers?.modelReady
const isServed = document.body.dataset.host === "client"
const signalReady = isServed ? tellServer : markup?.postMessage.bind(markup)

function tellServer(ready: boolean) {
  navigator.sendBeacon(ready ? "/viewer/ready" : "/viewer/gone")
}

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
  const render = createStage(canvas, model)
  manager.onLoad = render
  byId("loading").hidden = true
  if (signalReady) {
    window.captureModel = (maximumSide) => captureModel(render, maximumSide)
    window.sendModel = (maximumSide) => {
      void fetch("/viewer/picture", {
        method: "POST",
        body: captureModel(render, maximumSide) ?? ""
      })
    }
    signalReady(true)
    window.addEventListener("pagehide", () => signalReady(false))
  }
}

function captureModel(render: () => void, maximumSide: number) {
  const scale = Math.min(1, maximumSide / Math.max(canvas.width, canvas.height))
  const output = document.createElement("canvas")
  output.width = Math.round(canvas.width * scale)
  output.height = Math.round(canvas.height * scale)
  const context = output.getContext("2d")
  if (!context) return null

  const dark = matchMedia("(prefers-color-scheme: dark)").matches
  context.save()
  context.scale(output.width, output.height)
  const background = context.createRadialGradient(0.5, 0.5, 0, 0.5, 0.5, Math.SQRT1_2)
  background.addColorStop(0, dark ? "#303339" : "#fff")
  background.addColorStop(1, dark ? "#191a1d" : "#e8eaed")
  context.fillStyle = background
  context.fillRect(0, 0, 1, 1)
  context.restore()

  render()
  context.drawImage(canvas, 0, 0, output.width, output.height)
  return output.toDataURL("image/png")
}

function fail(message: string) {
  if (sendThumbnail) return sendThumbnail(null)
  signalReady?.(false)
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
