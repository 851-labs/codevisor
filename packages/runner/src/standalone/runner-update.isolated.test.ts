import { EventEmitter, once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it, onTestFinished, vi } from "vitest"

import { activateRunner } from "./runner-update.js"

const spawn = vi.hoisted(() => vi.fn())
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn
}))

const updating = async () => {
  const root = mkdtempSync(join(tmpdir(), "activate-"))
  const data = join(root, "runner-data")
  const stage = join(root, "stage")
  const runner = join(root, "runner")
  const server = createServer({ allowHalfOpen: true }, (socket) =>
    socket.once("data", () => socket.end("paused"))
  )
  onTestFinished(() => {
    vi.useRealTimers()
    server.close()
    rmSync(root, { recursive: true, force: true })
  })
  for (const dir of [data, stage, runner]) mkdirSync(dir)
  writeFileSync(join(runner, "VERSION"), "1.0.0")
  writeFileSync(join(runner, "RUNNER_UPDATE"), "1")
  writeFileSync(join(stage, "BUILD.json"), JSON.stringify({ version: "2.0.0" }))
  writeFileSync(
    join(data, "runner.json"),
    JSON.stringify({
      name: "test",
      serverUrl: "https://cloud.example",
      deviceId: "device",
      publicKey: "",
      secretKey: "",
      apiKey: "",
      chatKey: ""
    })
  )
  server.listen(join(data, "update.sock"))
  await once(server, "listening")

  const launched = Promise.withResolvers<void>()
  const child = Object.assign(new EventEmitter(), {
    unref: vi.fn(),
    kill: vi.fn(),
    connected: true,
    send: vi.fn(),
    disconnect: vi.fn()
  })
  const installed = () => readFileSync(join(runner, "VERSION"), "utf8").trim()
  const restarts: string[] = []
  spawn
    .mockImplementationOnce(() => {
      launched.resolve()
      return child
    })
    .mockImplementation(() => {
      restarts.push(installed())
      return Object.assign(new EventEmitter(), { unref: vi.fn() })
    })
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const result = activateRunner(data, stage, "device", true, "2.0.0")
  await Promise.race([launched.promise, result])
  return {
    child,
    result,
    installed,
    restarts,
    pending: () => existsSync(join(root, "runner.pending"))
  }
}

it("allows a slow local startup and still gives Cloud a full connection window", async () => {
  const { child, result, installed, pending } = await updating()
  vi.advanceTimersByTime(119_999)
  child.emit("message", "ready")
  vi.advanceTimersByTime(179_999)
  expect(child.kill).not.toHaveBeenCalled()
  expect(pending()).toBe(true)
  child.emit("message", "connected")
  expect(await result).toBe(true)
  expect(installed()).toBe("2.0.0")
  expect(pending()).toBe(false)
  expect(child.send).toHaveBeenCalledWith("committed")
  expect(child.disconnect).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(["startup", "connection"])(
  "waits for exit and restores the installed runner after a %s timeout",
  async (phase) => {
    const { child, result, installed, pending, restarts } = await updating()
    const failure = expect(result).rejects.toThrow("failed to connect")
    if (phase === "connection") child.emit("message", "ready")
    vi.advanceTimersByTime(phase === "startup" ? 120_000 : 180_000)
    expect(child.kill).toHaveBeenCalledOnce()
    expect(child.unref).not.toHaveBeenCalled()
    child.emit("message", "connected")
    child.emit("exit", null, "SIGKILL")
    await failure
    expect(installed()).toBe("1.0.0")
    expect(pending()).toBe(false)
    expect(restarts).toEqual(["1.0.0"])
  }
)
