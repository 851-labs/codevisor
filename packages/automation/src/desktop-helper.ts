import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomUUID } from "node:crypto"
import { StringDecoder } from "node:string_decoder"

import { recordOrEmpty } from "./unknown-values.js"

interface PendingRequest {
  readonly resolve: (value: unknown) => void
  readonly reject: (cause: Error) => void
  readonly cleanup: () => void
}

const abortError = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new Error("Computer Use request was cancelled")

export interface HelperClient {
  readonly request: (
    payload: Readonly<Record<string, unknown>>,
    signal: AbortSignal
  ) => Promise<unknown>
  readonly close: () => Promise<void>
  readonly isClosed: () => boolean
}

export const jsonLineClient = (
  write: (line: string) => void,
  closeTransport: (cancelled: boolean) => Promise<void>,
  subscribe: (onData: (data: Buffer) => void, onClose: (cause?: Error) => void) => void,
  dropConnectionOnCancel: boolean,
  changed?: () => void
): HelperClient => {
  const pending = new Map<string, PendingRequest>()
  const decoder = new StringDecoder("utf8")
  let buffer = ""
  let closed: Error | undefined
  const failAll = (cause = new Error("Computer Use helper closed")) => {
    closed = cause
    for (const request of pending.values()) {
      request.cleanup()
      request.reject(cause)
    }
    pending.clear()
  }
  const close = async (cancelled = false) => {
    failAll()
    await closeTransport(cancelled)
  }
  subscribe((data) => {
    buffer += decoder.write(data)
    while (true) {
      const newline = buffer.indexOf("\n")
      if (newline < 0) break
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (line.trim().length === 0) continue
      try {
        const message = recordOrEmpty(JSON.parse(line))
        if (message.type === "changed") changed?.()
        if (typeof message.id !== "string") continue
        const request = pending.get(message.id)
        if (request === undefined) continue
        pending.delete(message.id)
        request.cleanup()
        if (typeof message.error === "string")
          request.reject(Object.assign(new Error(message.error), { code: message.code }))
        else request.resolve(message.result)
      } catch {}
    }
  }, failAll)
  return {
    request: (payload, signal) => {
      if (closed !== undefined) return Promise.reject(closed)
      if (signal.aborted) return Promise.reject(abortError(signal))
      const id = randomUUID()
      return new Promise<unknown>((resolve, reject) => {
        const onAbort = () => {
          pending.delete(id)
          reject(abortError(signal))
          if (dropConnectionOnCancel) void close(true)
        }
        signal.addEventListener("abort", onAbort, { once: true })
        pending.set(id, {
          resolve,
          reject,
          cleanup: () => signal.removeEventListener("abort", onAbort)
        })
        write(`${JSON.stringify({ id, ...payload })}\n`)
      })
    },
    close,
    isClosed: () => closed !== undefined
  }
}

export const connectChildHelper = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  changed?: () => void
): HelperClient => {
  const processHandle: ChildProcessWithoutNullStreams = spawn(command, args, {
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  })
  let stderr = ""
  processHandle.stdin.on("error", () => undefined)
  processHandle.stderr.on("data", (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString("utf8")}`.slice(-8_000)
  })
  return jsonLineClient(
    (line) => processHandle.stdin.write(line),
    async (cancelled) => {
      if (processHandle.exitCode !== null || processHandle.signalCode !== null) return
      if (cancelled) {
        processHandle.kill()
        return
      }
      processHandle.stdin.end()
      if (process.platform === "win32") {
        const timer = setTimeout(() => processHandle.kill(), 3000)
        timer.unref()
        processHandle.once("exit", () => clearTimeout(timer))
      } else processHandle.kill("SIGTERM")
    },
    (onData, onClose) => {
      processHandle.stdout.on("data", onData)
      processHandle.once("error", onClose)
      processHandle.once("exit", (code) =>
        onClose(new Error(stderr.trim() || `Computer Use helper exited with ${code}`))
      )
    },
    process.platform === "win32",
    changed
  )
}
