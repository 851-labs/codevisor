import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createConnection, type Socket } from "node:net"
import { join } from "node:path"

import { CallToolResultSchema } from "@modelcontextprotocol/core"
import type { CallToolResult } from "@modelcontextprotocol/server"
import ffmpeg from "ffmpeg-static"

import type { AutomationToolProvider } from "./automation-provider.js"
import { computerResultApp, textToolResult } from "./automation-provider.js"
import { makeRecordingArtifacts } from "./computer-use-recording-artifacts.js"
import { makeComputerUseRepls } from "./computer-use-repl.js"
import { computerUseTools } from "./computer-use-tools.js"
import { waitForComputerState } from "./computer-use-wait.js"
import { connectChildHelper, jsonLineClient, type HelperClient } from "./desktop-helper.js"
import { findServerResource, type ServerResourceOptions } from "./server-resources.js"
import { recordOrEmpty } from "./unknown-values.js"
import { windowsDesktopHelper, windowsDesktopStatus } from "./windows-desktop.js"
import type { WindowsPreviews } from "./windows-previews.js"

export { computerUseTools } from "./computer-use-tools.js"
const HOUSEKEEPING_TIMEOUT_MS = 30_000
const NATIVE_REPLY_MARGIN_MS = 1_000

const housekeepingSignal = (): AbortSignal => {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new Error("Computer Use helper timed out")),
    HOUSEKEEPING_TIMEOUT_MS
  )
  timer.unref?.()
  return controller.signal
}

const toolResult = (value: unknown): CallToolResult => {
  const parsed = CallToolResultSchema.safeParse(value)
  if (!parsed.success) throw new Error("Computer Use helper returned an invalid tool result")
  return parsed.data
}

const stablePathHash = (value: string): string => {
  let hash = 2_166_136_261
  for (const byte of Buffer.from(value)) {
    hash ^= byte
    hash = Math.imul(hash, 16_777_619) >>> 0
  }
  return hash.toString(16)
}

export const macComputerUseSocketPath = (
  dataDir: string,
  userId = process.getuid?.() ?? 0
): string => `/tmp/codevisor-cu-${userId}-${stablePathHash(dataDir)}.sock`

const macBridgeConfiguration = (
  dataDir: string
): { readonly socketPath: string; readonly token: string } | undefined => {
  const envSocketPath = process.env.CODEVISOR_COMPUTER_USE_SOCKET
  const envToken = process.env.CODEVISOR_COMPUTER_USE_TOKEN
  if (envSocketPath !== undefined && envToken !== undefined) {
    return { socketPath: envSocketPath, token: envToken }
  }
  const socketPath = macComputerUseSocketPath(dataDir)
  const tokenPath = join(dataDir, "computer-use-token")
  if (!existsSync(socketPath) || !existsSync(tokenPath)) return undefined
  try {
    const token = readFileSync(tokenPath, "utf8").trim()
    return token.length === 0 ? undefined : { socketPath, token }
  } catch {
    return undefined
  }
}

export const macNativeHostAvailable = (dataDir: string): boolean =>
  macBridgeConfiguration(dataDir) !== undefined

const connectMacHelper = async (dataDir: string): Promise<HelperClient> => {
  const configuration = macBridgeConfiguration(dataDir)
  if (configuration === undefined) {
    throw new Error("Computer Use requires the native Codevisor app on macOS")
  }
  const { socketPath, token } = configuration
  const socket = await new Promise<Socket>((resolve, reject) => {
    const connection = createConnection(socketPath)
    connection.once("connect", () => resolve(connection))
    connection.once("error", reject)
  })
  const client = jsonLineClient(
    (line) => socket.write(line),
    async () => {
      socket.end()
      socket.destroy()
    },
    (onData, onClose) => {
      socket.on("data", onData)
      socket.once("close", () => onClose())
      socket.once("error", onClose)
    },
    true
  )
  try {
    await client.request({ type: "authenticate", token }, housekeepingSignal())
    return client
  } catch (cause) {
    await client.close()
    throw cause
  }
}

export const requestMacScreenSharing = async (
  dataDir: string,
  request: Readonly<Record<string, unknown>>
): Promise<unknown> => {
  const client = await connectMacHelper(dataDir)
  try {
    return await client.request({ type: "screenSharing", request }, housekeepingSignal())
  } finally {
    await client.close()
  }
}

export const linuxComputerUseHelperPath = (
  options: ServerResourceOptions = {}
): string | undefined => findServerResource("computer-use-linux.py", options)

const linuxHelperStatus = (): { readonly available: boolean; readonly detail?: string } => {
  if (linuxComputerUseHelperPath() === undefined) {
    return { available: false, detail: "The Linux Computer Use helper is not installed" }
  }
  const probe = spawnSync(
    "python3",
    ["-c", "import gi; gi.require_version('Atspi', '2.0'); from gi.repository import Atspi"],
    { encoding: "utf8", timeout: 5_000 }
  )
  if (probe.status === 0) return { available: true }
  return {
    available: false,
    detail:
      "Computer Use requires Ubuntu accessibility packages. Install python3-gi, " +
      "gir1.2-atspi-2.0, and gir1.2-gtk-3.0."
  }
}

const connectLinuxHelper = async (): Promise<HelperClient> => {
  const script = linuxComputerUseHelperPath()
  if (script === undefined) throw new Error("The Linux Computer Use helper is not installed")
  return connectChildHelper("python3", [script], process.env)
}

const connectWindowsHelper = async (dataDir: string): Promise<HelperClient> => {
  const status = windowsDesktopStatus()
  if (!status.available) throw new Error(status.detail)
  return connectChildHelper(windowsDesktopHelper, ["computer"], {
    ...process.env,
    CODEVISOR_RECORDING_DIRECTORY: join(dataDir, "computer-use-recordings"),
    CODEVISOR_FFMPEG: typeof ffmpeg === "string" ? ffmpeg : undefined
  })
}

const connectPlatformHelper = (dataDir: string): Promise<HelperClient> => {
  if (process.platform === "darwin") return connectMacHelper(dataDir)
  if (process.platform === "win32") return connectWindowsHelper(dataDir)
  if (process.platform === "linux") return connectLinuxHelper()
  return Promise.reject(new Error(`Computer Use is unavailable on ${process.platform}`))
}

const computerUseDeclinedMessage = "The user didn't allow Computer Use on this Mac."

const permissionRequired = (cause: unknown): boolean =>
  cause instanceof Error && "code" in cause && cause.code === "accessibilityRequired"

export const makeComputerUseProvider = (
  dataDir: string,
  previews?: WindowsPreviews
): AutomationToolProvider & {
  readonly ensureSetup: () => Promise<void>
  readonly status: () => Readonly<Record<string, unknown>>
} => {
  const perSessionConnections = process.platform === "darwin" || process.platform === "win32"
  const helpers = new Map<string, Promise<HelperClient>>()
  const repls = makeComputerUseRepls()
  const recordingArtifacts = makeRecordingArtifacts()
  const helperKey = (sessionId: string): string => (perSessionConnections ? sessionId : "shared")
  let linuxStatus: { readonly available: boolean; readonly detail?: string } | undefined
  const platformStatus = (): { readonly available: boolean; readonly detail?: string } => {
    if (process.platform === "darwin") {
      return macBridgeConfiguration(dataDir) === undefined
        ? { available: false, detail: "Open the native Codevisor app to use Computer Use" }
        : { available: true }
    }
    if (process.platform === "win32") return windowsDesktopStatus()
    if (process.platform === "linux") {
      if (linuxStatus?.available !== true) linuxStatus = linuxHelperStatus()
      return linuxStatus
    }
    return { available: false, detail: `Computer Use is unavailable on ${process.platform}` }
  }
  const connect = async (sessionId: string): Promise<HelperClient> => {
    const key = helperKey(sessionId)
    const existing = helpers.get(key)
    if (existing !== undefined) {
      const client = await existing
      if (!client.isClosed()) return client
      if (helpers.get(key) === existing) helpers.delete(key)
      return connect(sessionId)
    }
    const created = connectPlatformHelper(dataDir).catch((cause: unknown) => {
      if (helpers.get(key) === created) helpers.delete(key)
      throw cause
    })
    helpers.set(key, created)
    return created
  }
  const release = async (sessionId: string): Promise<void> => {
    const key = helperKey(sessionId)
    const pending = helpers.get(key)
    if (pending === undefined) return
    helpers.delete(key)
    const active = await pending.catch(() => undefined)
    await active?.close().catch(() => undefined)
  }

  const provider: ReturnType<typeof makeComputerUseProvider> = {
    id: "computer",
    tools: computerUseTools,
    ensureSetup: async () => {
      const client = await connect("setup")
      try {
        await client.request(
          { type: "tool", sessionId: "setup", tool: "list_apps", arguments: {} },
          housekeepingSignal()
        )
      } finally {
        if (perSessionConnections) await release("setup")
      }
    },
    status: () => ({ platform: process.platform, ...platformStatus() }),
    invoke: async (context, toolName, args) => {
      if (!computerUseTools.some((candidate) => candidate.name === toolName)) {
        return textToolResult(`Unknown Computer Use tool: ${toolName}`, true)
      }
      const signal = context.signal ?? new AbortController().signal
      let observed: ((value: unknown) => void) | undefined
      try {
        if (toolName === "js") {
          if (typeof args.code !== "string") return textToolResult("code is required", true)
          return await repls.execute(context.sessionId, args.code, (name, input) =>
            provider.invoke(context, name, input)
          )
        }
        if (toolName === "reset") {
          previews?.end(context.sessionId)
          await repls.reset(context.sessionId)
          return textToolResult(JSON.stringify({ reset: true }))
        }
        if (toolName === "wait_for") {
          return await waitForComputerState(
            args,
            (input) => provider.invoke(context, "get_app_state", input),
            undefined,
            process.platform === "darwin"
              ? async (ms) => {
                  await (
                    await connect(context.sessionId)
                  ).request(
                    {
                      type: "tool",
                      sessionId: context.sessionId,
                      agentLabel: context.agentLabel,
                      tool: "await_change",
                      arguments: { app: args.app, timeout_ms: ms }
                    },
                    signal
                  )
                }
              : undefined,
            context.deadline
          )
        }
        if (
          (args.delivery_mode ?? args.deliveryMode) === "foreground" &&
          (typeof args.foreground_reason !== "string" || !args.foreground_reason.trim())
        ) {
          return textToolResult(
            "Foreground delivery requires foreground_reason explaining why background cannot complete this action.",
            true
          )
        }
        if (
          !perSessionConnections &&
          (toolName === "find" ||
            (toolName === "get_app_state" && args.element_index !== undefined))
        ) {
          return textToolResult(
            "find and element_index reads are available on macOS and Windows.",
            true
          )
        }
        if (
          !perSessionConnections &&
          [
            "list_recording_targets",
            "start_recording",
            "stop_recording",
            "recording_status"
          ].includes(toolName)
        ) {
          return textToolResult("Screen recording is available on macOS and Windows.", true)
        }
        if (typeof args.app === "string") observed = previews?.observe(context.sessionId)
        const reply = await (
          await connect(context.sessionId)
        ).request(
          {
            type: "tool",
            sessionId: context.sessionId,
            agentLabel: context.agentLabel,
            tool: toolName,
            arguments: args,
            ...(context.deadline === undefined
              ? {}
              : {
                  budgetMs: Math.max(
                    0,
                    Math.floor(context.deadline - performance.now() - NATIVE_REPLY_MARGIN_MS)
                  )
                })
          },
          signal
        )
        const { preview, ...content } = recordOrEmpty(reply)
        const result = toolResult(content)
        observed?.(preview)
        const app = computerResultApp(result)
        if (app !== undefined) context.onApp?.(app)
        if (toolName === "stop_recording" || toolName === "recording_status") {
          return await recordingArtifacts.enrich(result, context)
        }
        return result
      } catch (cause) {
        observed?.(undefined)
        const { requestPermissions, ...retryContext } = context
        if (requestPermissions !== undefined && permissionRequired(cause)) {
          const allowed = await requestPermissions()
          if (!allowed) return textToolResult(computerUseDeclinedMessage, true)

          return provider.invoke(retryContext, toolName, args)
        }
        return textToolResult(cause instanceof Error ? cause.message : String(cause), true)
      }
    },
    finishTurn: async (sessionId) => {
      previews?.end(sessionId)
      if (!perSessionConnections) return
      void helpers
        .get(helperKey(sessionId))
        ?.then((active) => active.request({ type: "finishTurn", sessionId }, housekeepingSignal()))
        .catch(() => undefined)
    },
    closeSession: async (sessionId) => {
      previews?.end(sessionId)
      await repls.reset(sessionId)
      const active = await helpers.get(helperKey(sessionId))?.catch(() => undefined)
      await active
        ?.request({ type: "closeSession", sessionId }, housekeepingSignal())
        .catch(() => undefined)
      if (perSessionConnections) await release(sessionId)
      recordingArtifacts.closeSession(sessionId)
    },
    close: async () => {
      previews?.clear()
      await repls.close()
      recordingArtifacts.clear()
      const pending = [...helpers.values()]
      helpers.clear()
      await Promise.all(
        pending.map(async (candidate) => {
          const active = await candidate.catch(() => undefined)
          await active?.close().catch(() => undefined)
        })
      )
    }
  }
  return provider
}
