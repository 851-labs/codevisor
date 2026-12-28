import { once } from "node:events"
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ExecTaskEvent, MachineCallOrigin } from "@codevisor/api"
import { expect, it, onTestFinished } from "vitest"
import { z } from "zod"

import { runnerShell } from "./runner-shell.js"

const owner = { machineId: "paired", machineName: "Mac", sessionId: "chat" }
const local = { ...owner, machineId: "runner" }
const started = z.object({ taskId: z.uuid(), outputPath: z.string() })
const exec = "codevisor.shell.exec"
const get = "codevisor.shell.task_get"
const stop = "codevisor.shell.task_stop"
const activity = "codevisor.shell.activity"

const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "runner-shell-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const events: Array<ExecTaskEvent & { machineId: string }> = []
  const finished = Promise.withResolvers<ExecTaskEvent>()
  const shell = runnerShell({
    dataDir: root,
    env: () => ({
      HOME: root,
      SHELL: "/bin/sh",
      PATH: "/usr/bin:/bin",
      TEST_NODE: process.execPath
    }),
    onTask: (machineId, event) => {
      events.push({ machineId, ...event })
      if (event.task.state !== "running") finished.resolve(event)
    }
  })
  onTestFinished(shell.close)
  const call = (
    path: string,
    args: Record<string, unknown> = {},
    origin: MachineCallOrigin = owner,
    signal = new AbortController().signal
  ) => shell.invoke(path, args, origin, signal)
  return { root, call, events, finished: finished.promise, close: shell.close }
}

const waitingCommand = async () => {
  const ready = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  let peer: Socket | undefined
  const server = createServer((socket) => {
    peer = socket
    socket.once("error", () => socket.destroy())
    socket.once("close", () => disconnected.resolve())
    socket.resume()
    ready.resolve()
  })
  const listening = once(server, "listening")
  server.listen(0, "127.0.0.1")
  onTestFinished(async () => {
    peer?.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  await listening
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing listener port")
  const command = `"$TEST_NODE" -e 'require("node:net").connect(${address.port}, "127.0.0.1")' & wait`
  return { command, ready: ready.promise, disconnected: disconnected.promise }
}

it("runs local commands in the requested folder and logs both streams before returning", async () => {
  const { call, root, events } = await fixture()
  await writeFile(join(root, "input"), "from the checkout\n")
  const result = await call(
    exec,
    { command: "cat input; echo warning >&2; exit 7", cwd: root },
    local
  )

  const { output, outputPath } = z
    .object({ output: z.string(), outputPath: z.string() })
    .parse(result)
  expect(result).toEqual({
    exitCode: 7,
    timedOut: false,
    durationMs: expect.any(Number),
    output,
    outputPath
  })
  expect(output).toContain("from the checkout\n")
  expect(output).toContain("warning\n")
  expect(await readFile(outputPath, "utf8")).toBe(output)
  expect(await call(activity)).toEqual({ running: 0, lastActiveAt: expect.any(String) })
  expect(events).toEqual([])
})

it("returns the server's character tail and points to the complete private log", async () => {
  const { call, root } = await fixture()
  const result = await call(exec, { command: "printf 'first%30000s' end", cwd: root })
  const { outputPath } = z.object({ outputPath: z.string() }).parse(result)
  const tail = "end".padStart(30_000)
  expect(result).toMatchObject({
    output: `[5 earlier characters cut; the full output is in ${outputPath}]\n${tail}`
  })
  expect((await stat(outputPath)).mode & 0o077).toBe(0)
  expect(await readFile(outputPath, "utf8")).toBe("first" + tail)
})

it("announces background changes to the authenticated session and retains the exit status", async () => {
  const { call, root, events, finished } = await fixture()
  const command = "echo built; exit 3"
  const args = {
    command,
    cwd: root,
    description: "Build",
    run_in_background: true,
    callerAgentId: "spoof"
  }
  const result = await call(exec, args)
  const receipt = started.parse(result)
  expect(result).toEqual(receipt)
  const event = await finished
  expect(events).toMatchObject([
    {
      machineId: "paired",
      sessionId: "chat",
      task: { ...receipt, state: "running" },
      outputTail: ""
    },
    {
      machineId: "paired",
      sessionId: "chat",
      task: {
        ...receipt,
        command,
        cwd: root,
        description: "Build",
        state: "exited",
        exitCode: 3,
        startedAt: expect.any(String),
        finishedAt: expect.any(String)
      },
      outputTail: "built\n"
    }
  ])
  expect(await call(get, receipt)).toEqual(event.task)
  expect(await call(stop, receipt)).toEqual(event.task)
  expect(await call(activity)).toEqual({ running: 0, lastActiveAt: event.task.finishedAt })
})

it("only lets the owning machine and session read or stop a background process tree", async () => {
  const gate = await waitingCommand()
  const { call, root, finished } = await fixture()
  const request = new AbortController()
  const args = { command: gate.command, cwd: root, run_in_background: true }
  const { taskId } = started.parse(await call(exec, args, owner, request.signal))
  request.abort()
  await expect(Promise.race([gate.ready, finished])).resolves.toBeUndefined()
  expect(await call(activity, {}, local)).toEqual({ running: 1 })

  const machine = { machineId: owner.machineId, machineName: owner.machineName }
  for (const caller of [local, { ...owner, sessionId: "other" }, machine]) {
    await expect(call(get, { taskId }, caller)).rejects.toMatchObject({ status: 404 })
    await expect(call(stop, { taskId, callerAgentId: "chat" }, caller)).rejects.toMatchObject({
      status: 404
    })
  }
  await expect(call(stop, { taskId: "2147483647" })).rejects.toMatchObject({ status: 404 })
  expect(await call(get, { taskId })).toMatchObject({ state: "running" })
  const result = await call(stop, { taskId })
  await gate.disconnected
  expect(result).toMatchObject({ taskId, state: "stopped", finishedAt: expect.any(String) })
  expect((await finished).task).toEqual(result)
  await expect(call(get, { taskId }, local)).rejects.toMatchObject({ status: 404 })
})

it("cancels a live foreground command and its child when the caller disconnects", async () => {
  const gate = await waitingCommand()
  const { call, root } = await fixture()
  const request = new AbortController()
  const running = call(exec, { command: gate.command, cwd: root }, local, request.signal)
  await expect(Promise.race([gate.ready, running])).resolves.toBeUndefined()
  expect(await call(activity)).toEqual({ running: 1 })
  const reason = new Error("caller disconnected")
  request.abort(reason)
  await expect(running).rejects.toBe(reason)
  await gate.disconnected
  expect(await call(activity)).toEqual({ running: 0, lastActiveAt: expect.any(String) })
})

it("isolates each runner's jobs and drains its own work on shutdown", async () => {
  const gate = await waitingCommand()
  const { call, root, finished, close } = await fixture()
  const receipt = started.parse(
    await call(exec, { command: gate.command, cwd: root, run_in_background: true })
  )
  await expect(Promise.race([gate.ready, finished])).resolves.toBeUndefined()

  const other = await fixture()
  expect(await other.call(activity)).toEqual({ running: 0 })
  await expect(other.call(stop, receipt)).rejects.toMatchObject({ status: 404 })
  await other.close()
  expect(await call(get, receipt)).toMatchObject({ state: "running" })

  const pending = call(exec, { command: "echo late", cwd: root })
  const closing = close()
  await expect(pending).rejects.toMatchObject({ status: 503 })
  await closing
  await gate.disconnected
  expect((await finished).task.state).toBe("stopped")
  expect(await readdir(join(root, "exec-tasks"))).toHaveLength(1)
})

it("rejects invalid, cancelled and unrelated requests before launching any commands", async () => {
  const { call, root } = await fixture()
  const command = "echo unreachable"
  await expect(call(exec, { command: " " })).rejects.toMatchObject({ code: "invalid_command" })
  await expect(call(exec, { command, cwd: "." })).rejects.toMatchObject({ code: "invalid_path" })
  await expect(call(exec, { command, cwd: join(root, "missing") })).rejects.toMatchObject({
    code: "invalid_cwd"
  })
  await expect(call(exec, { command, run_in_background: "yes" })).rejects.toMatchObject({
    status: 400
  })
  await expect(call(exec, { command }, owner, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError"
  })
  await expect(call("codevisor.machine.exec", { command })).rejects.toMatchObject({ status: 404 })
  expect(await readdir(root)).toEqual([])
  expect(await call(activity)).toEqual({ running: 0 })
})
