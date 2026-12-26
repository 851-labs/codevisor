import { once } from "node:events"
import { PassThrough } from "node:stream"

import { makeNdjsonTransport } from "@codevisor/agent-runtime"
import type { StdioEndpoint } from "@codevisor/agent-runtime"
import { describe, expect, it, vi } from "vitest"

import { codexExitWording, wireCodexClient } from "./client.js"

interface FakeChild {
  readonly endpoint: StdioEndpoint
  readonly stdout: PassThrough
  readonly stderr: PassThrough
  readonly stdin: PassThrough
  exit: (error?: Error) => void
  frames: () => Array<unknown>
  killed: () => boolean
}

const makeFakeChild = (): FakeChild => {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const exitHandlers: Array<(error: Error | undefined) => void> = []
  const written: Array<string> = []
  stdin.on("data", (chunk: Buffer | string) => written.push(chunk.toString()))
  let killed = false
  return {
    endpoint: {
      kill: () => {
        killed = true
      },
      onExit: (handler) => {
        exitHandlers.push(handler)
      },
      stderr,
      stdin,
      stdout
    },
    exit: (error) => {
      for (const handler of exitHandlers) handler(error)
    },
    frames: () =>
      written
        .join("")
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line): unknown => JSON.parse(line)),
    killed: () => killed,
    stderr,
    stdin,
    stdout
  }
}

const makeClient = (child: FakeChild) =>
  wireCodexClient(makeNdjsonTransport(child.endpoint, codexExitWording))

describe("codex client over the ndjson transport", () => {
  it("round-trips an outbound request", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const reply = client.request("thread/list", { cursor: null })
    expect(child.frames()).toEqual([{ id: 1, method: "thread/list", params: { cursor: null } }])
    child.stdout.write(`${JSON.stringify({ id: 1, result: { ok: true } })}\n`)
    await expect(reply).resolves.toEqual({ ok: true })
  })

  it("rejects an outbound request on a JSON-RPC error", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const reply = client.request("thread/list")
    child.stdout.write(`${JSON.stringify({ error: { message: "nope" }, id: 1 })}\n`)
    await expect(reply).rejects.toThrow("nope")
  })

  it("dispatches notifications and reassembles frames split across chunks", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const seen: Array<{ method: string; params: unknown }> = []
    client.onNotification((method, params) => seen.push({ method, params }))
    const frame = `${JSON.stringify({ method: "item/started", params: { itemId: "i1" } })}\n`
    child.stdout.write(frame.slice(0, 10))
    child.stdout.write(frame.slice(10))
    expect(seen).toEqual([{ method: "item/started", params: { itemId: "i1" } }])
  })

  it("ignores lines that are not JSON objects", () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const seen: Array<string> = []
    client.onNotification((method) => seen.push(method))
    child.stdout.write(`not json\nnull\n${JSON.stringify({ method: "item/good" })}\n`)
    expect(seen).toEqual(["item/good"])
  })

  it("skips a notification whose handler throws and keeps dispatching", ({ onTestFinished }) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    onTestFinished(() => logged.mockRestore())
    const child = makeFakeChild()
    const client = makeClient(child)
    const seen: Array<string> = []
    client.onNotification((method) => {
      if (method === "item/bad") throw new TypeError("mapping bug")
      seen.push(method)
    })
    child.stdout.write(
      `${JSON.stringify({ method: "item/bad" })}\n${JSON.stringify({ method: "item/good" })}\n`
    )
    expect(seen).toEqual(["item/good"])
    expect(logged).toHaveBeenCalledWith(
      "Error handling codex notification item/bad",
      new TypeError("mapping bug")
    )
  })

  it("fails only the request whose handler throws synchronously", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    client.onRequest(() => {
      throw new TypeError("mapping bug")
    })
    const response = once(child.stdin, "data")
    child.stdout.write(`${JSON.stringify({ id: 4, method: "item/tool/requestUserInput" })}\n`)
    await response
    expect(child.frames()).toEqual([{ error: { code: -32000, message: "mapping bug" }, id: 4 }])
  })

  it("answers a server→client request through the handler", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    client.onRequest((method) => Promise.resolve({ answered: method }))
    const response = once(child.stdin, "data")
    child.stdout.write(
      `${JSON.stringify({ id: 9, method: "item/tool/requestUserInput", params: {} })}\n`
    )
    await response
    expect(child.frames()).toEqual([{ id: 9, result: { answered: "item/tool/requestUserInput" } }])
  })

  it("replies -32601 when no request handler is registered", async () => {
    const child = makeFakeChild()
    makeClient(child)
    child.stdout.write(`${JSON.stringify({ id: 3, method: "whatever" })}\n`)
    expect(child.frames()).toEqual([
      { error: { code: -32601, message: "No handler for whatever" }, id: 3 }
    ])
  })

  it("drops a reply that settles after the process died (the crash regression)", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const answer = Promise.withResolvers<unknown>()
    client.onRequest(() => answer.promise)
    child.stdout.write(
      `${JSON.stringify({ id: 5, method: "item/tool/requestUserInput", params: {} })}\n`
    )
    child.exit()
    answer.resolve({ answers: {} })
    await answer.promise
    expect(child.frames()).toEqual([])
  })

  it("drops a reply that settles after deliberate close, with stdin already ended", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const answer = Promise.withResolvers<unknown>()
    client.onRequest(() => answer.promise)
    child.stdout.write(
      `${JSON.stringify({ id: 6, method: "item/commandExecution/requestApproval", params: {} })}\n`
    )
    client.close()
    expect(child.killed()).toBe(true)
    answer.resolve({ decision: "accept" })
    await answer.promise
    expect(child.frames()).toEqual([])
  })

  it("aborts in-flight server→client requests when the process dies", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const signals: Array<AbortSignal> = []
    client.onRequest((_method, _params, signal) => {
      signals.push(signal)
      return new Promise(() => undefined)
    })
    const closeErrors: Array<Error> = []
    client.onClose((error) => closeErrors.push(error))
    child.stdout.write(
      `${JSON.stringify({ id: 7, method: "item/tool/requestUserInput", params: {} })}\n`
    )
    expect(signals[0]?.aborted).toBe(false)
    child.stderr.write("codex blew up")
    child.exit()
    expect(signals[0]?.aborted).toBe(true)
    expect(closeErrors.map((error) => error.message)).toEqual(["codex blew up"])
  })

  it("aborts in-flight server→client requests on deliberate close without reporting a crash", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const signals: Array<AbortSignal> = []
    client.onRequest((_method, _params, signal) => {
      signals.push(signal)
      return new Promise(() => undefined)
    })
    const closeErrors: Array<Error> = []
    client.onClose((error) => closeErrors.push(error))
    child.stdout.write(
      `${JSON.stringify({ id: 8, method: "item/tool/requestUserInput", params: {} })}\n`
    )
    client.close()
    expect(signals[0]?.aborted).toBe(true)
    expect(closeErrors).toEqual([])
  })

  it("rejects outstanding outbound requests with the stderr tail on exit", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const reply = client.request("turn/start")
    child.stderr.write("panic: everything is on fire")
    child.exit()
    await expect(reply).rejects.toThrow("panic: everything is on fire")
  })

  it("falls back to the exit message when the process dies silently", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const reply = client.request("turn/start")
    child.exit()
    await expect(reply).rejects.toThrow("codex app-server exited")
  })

  it("doesn't blame the untrusted folder notice for an exit", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const reply = client.request("turn/start")
    child.stderr.write(
      [
        "\u001b[2m2026-12-19T05:14:20.123456Z\u001b[0m \u001b[31mERROR\u001b[0m \u001b[2mcodex_app_server\u001b[0m\u001b[2m:\u001b[0m Project-local config, hooks, and exec policies are disabled in the following folders until the project is trusted, but skills still load.",
        "    1. C:\\Users\\someone\\project\\.codex",
        "    To load project-local config, hooks, and exec policies, add C:\\Users\\someone\\project as a trusted project in C:\\Users\\someone\\.codex\\config.toml.",
        ""
      ].join("\n")
    )
    child.exit()
    await expect(reply).rejects.toThrow("codex app-server exited")
  })

  it("contains a stdin pipe error as a session failure instead of a process crash", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const closeErrors: Array<Error> = []
    client.onClose((error) => closeErrors.push(error))
    const closed = new Promise<void>((resolve) => client.onClose(() => resolve()))
    child.stdin.destroy(new Error("EPIPE"))
    await closed
    expect(closeErrors.map((error) => error.message)).toEqual(["EPIPE"])
    client.notify("noop")
    await expect(client.request("turn/start")).rejects.toThrow(
      "codex app-server connection is closed"
    )
  })

  it("rejects new requests after deliberate close and fires close handlers only once", async () => {
    const child = makeFakeChild()
    const client = makeClient(child)
    const closeErrors: Array<Error> = []
    client.onClose((error) => closeErrors.push(error))
    const reply = client.request("turn/start")
    client.close()
    await expect(reply).rejects.toThrow("codex client closed")
    child.exit()
    expect(closeErrors).toEqual([])
    await expect(client.request("thread/list")).rejects.toThrow(
      "codex app-server connection is closed"
    )
  })
})
