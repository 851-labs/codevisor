import { spawn } from "node:child_process"
import { Duplex } from "node:stream"

import {
  makeComputerUseProvider,
  windowsDesktopHelper,
  windowsDesktopStatus,
  WindowsPreviews
} from "@codevisor/automation"

import { vncScreenSharing } from "../routes/screen-sharing-vnc.js"
import type { ScreenSharingVNCConfig, VNCDesktop, VNCDesktops } from "../server-context-types.js"
import { WindowsAudio } from "./windows-audio.js"
import { windowsClipboard } from "./windows-clipboard.js"

export const windowsDesktops = (dataDir: string) => {
  const previews = new WindowsPreviews()
  const audio = new WindowsAudio()
  const desktops: VNCDesktops = {
    current: (target) => {
      const status = windowsDesktopStatus()
      if (!status.available) return undefined
      if (target?.toLowerCase().startsWith("computer-use:")) return previewOf(previews, target)
      return desktopFor({
        socket: "windows-desktop",
        name: "Windows desktop",
        screen: true,
        size: { width: status.width, height: status.height },
        clipboard: windowsClipboard,
        ...(status.audio ? { audio } : {}),
        openStream: () => openWindowsScreen(["screen"])
      })
    }
  }
  return { desktops, makeComputerProvider: () => makeComputerUseProvider(dataDir, previews) }
}

const desktopFor = (config: ScreenSharingVNCConfig): VNCDesktop => ({
  displays: [config],
  supportsPreviews: true,
  respond: vncScreenSharing([{ config }])
})

const previewOf = (previews: WindowsPreviews, target: string): VNCDesktop => {
  const active = previews.current(target.slice("computer-use:".length))
  if (active === undefined) {
    return {
      displays: [],
      respond: async () => ({
        version: 1,
        status: "unavailable",
        provider: "vnc",
        reason: "nothing-to-view",
        message: "The agent is not controlling an app right now.",
        displays: []
      })
    }
  }
  const { window, signal } = active
  const args = ["preview", String(window.id), String(window.pid), window.started]
  return desktopFor({
    socket: "windows-preview",
    previewId: target,
    name: window.name,
    size: { width: window.width, height: window.height },
    openStream: () => openWindowsScreen(args, signal)
  })
}

const openWindowsScreen = (args: string[], signal?: AbortSignal): Duplex => {
  const child = spawn(windowsDesktopHelper, args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"]
  })
  const stream = new Duplex({
    read: () => {
      child.stdout.resume()
    },
    write: (chunk: Buffer, _encoding, done) => {
      child.stdin.write(chunk, done)
    }
  })
  child.stdout.on("data", (bytes: Buffer) => {
    if (!stream.push(bytes)) child.stdout.pause()
  })
  child.stdin.once("error", (error) => stream.destroy(error))
  child.stdout.once("error", (error) => stream.destroy(error))
  child.once("error", (error) => stream.destroy(error))
  child.once("exit", () => stream.destroy())
  const stop = () => stream.destroy()
  signal?.addEventListener("abort", stop, { once: true })
  if (signal?.aborted) stop()
  stream.once("close", () => {
    signal?.removeEventListener("abort", stop)
    child.stdin.end()
    child.stdout.destroy()
    if (child.exitCode !== null) return
    const timer = setTimeout(() => child.kill(), 2000)
    timer.unref()
    child.once("exit", () => clearTimeout(timer))
  })
  return stream
}
