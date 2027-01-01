import { spawn } from "node:child_process"
import { dirname, join } from "node:path"
import { Duplex } from "node:stream"
import { fileURLToPath } from "node:url"

import { connectRunner } from "@codevisor/runner"

import { runnerPart } from "./runner-parts.mjs"

const { framedTransport } = await runnerPart("wire-frames")

const pathOf = (relative) => fileURLToPath(new URL(relative, import.meta.url))
const nodeRunner = pathOf("../../../packages/runner/dist/main.js")
const terminalResources = pathOf("../../../packages/terminal/resources")
const videoTool =
  process.env.FFMPEG_BIN ??
  pathOf(
    "../../../packages/files/node_modules/ffmpeg-static/ffmpeg" +
      (process.platform === "win32" ? ".exe" : "")
  )

const bloodCommand = (dataDir) => {
  const program = process.env.CODEVISOR_BLOOD_RUNNER
  if (program === undefined) throw new Error("Set CODEVISOR_BLOOD_RUNNER to the Blood runner")

  const folders = ["--data-dir", dataDir, "--terminal-resources", terminalResources]
  return [program, ...folders, "--video-tool", videoTool, ...pageToolWords(program)]
}

const pageToolWords = (program) => {
  const pageTool =
    process.env.CODEVISOR_PAGE_TOOL ??
    (process.platform === "win32"
      ? join(dirname(program), "../runtime/draw-page/draw-page.mjs")
      : undefined)
  return pageTool === undefined ? [] : ["--page-tool", pageTool]
}

const nodeCommand = (dataDir) => [process.execPath, nodeRunner, "--data-dir", dataDir]

const usualHooks = {
  refreshLocalEnvironment: () => Promise.resolve(),
  launchEnvironment: (own) => own,
  terminalEnvironment: (own) => own,
  desktopResumed: () => Promise.resolve(),
  onTerminalsRestoring: () => undefined,
  onFault: (fault) => console.error("fault", fault),
  log: (line) => console.error(line)
}

const noSink = () => undefined

const watched = (transport, onReceived) => {
  if (onReceived === undefined) return transport

  return {
    ...transport,
    onMessage: (handler) =>
      transport.onMessage((message) => {
        onReceived(message)
        handler(message)
      })
  }
}

const startRunner = (command, options) => {
  const { env = process.env, hooks = {}, sinkFor = noSink, onReceived } = options
  const [program, ...args] = command
  const started = {}
  const runner = connectRunner({
    ...usualHooks,
    ...hooks,
    connect: () => {
      const pipes = process.platform === "win32" && program === process.env.CODEVISOR_BLOOD_RUNNER
      const channel = process.platform === "win32" ? "overlapped" : "pipe"
      const stdio = pipes ? ["pipe", "pipe", "inherit"] : ["ignore", "inherit", "inherit", channel]
      const child = spawn(program, args, { env, stdio })
      started.child = child
      started.exited = new Promise((resolve) => child.once("exit", resolve))
      const stream = pipes
        ? Duplex.from({ readable: child.stdout, writable: child.stdin })
        : child.stdio[3]
      return watched(framedTransport(stream), onReceived)
    }
  })
  runner.events.deliverTo({
    sinkFor,
    receipts: { applied: () => Promise.resolve(new Map()), record: () => undefined }
  })
  return Object.assign(runner, { process: started })
}

export const startBloodRunner = (dataDir, options = {}) =>
  startRunner(bloodCommand(dataDir), options)

export const startNodeRunner = (dataDir, options = {}) => startRunner(nodeCommand(dataDir), options)
