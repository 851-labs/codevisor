import { spawn } from "node:child_process"
import { once } from "node:events"

import { expect, onTestFinished, test, vi } from "vitest"

import { openOnDemandPort } from "./on-demand-port.ts"
import { findAvailablePort } from "./ports.ts"

const program = `
  require("node:http")
    .createServer((request, response) => response.end("from " + process.pid))
    .listen(Number(process.argv[1]), "127.0.0.1")
`

async function opened(source = program, idleMs?: number) {
  const port = await findAvailablePort(45_000 + (process.pid % 1000), 45_000, 2_000)
  const start = vi.fn((inner: number) => spawn(process.execPath, ["-e", source, String(inner)]))
  const gate = await openOnDemandPort({
    port,
    hosts: ["127.0.0.1"],
    start,
    ...(idleMs === undefined ? {} : { idleMs })
  })
  onTestFinished(gate.stop)
  const ask = async () =>
    (await fetch(`http://127.0.0.1:${port}`, { headers: { connection: "close" } })).text()
  return { gate, start, ask }
}

test("the program starts once, with the first callers", async () => {
  const { gate, start, ask } = await opened()
  expect(gate.isRunning()).toBe(false)

  const answers = await Promise.all([ask(), ask(), ask()])

  expect(new Set(answers).size).toBe(1)
  expect(start).toHaveBeenCalledTimes(1)
})

test("an unused program ends and comes back with the next caller", async () => {
  const { gate, start, ask } = await opened(program, 20)
  const first = await ask()
  await vi.waitFor(() => expect(gate.isRunning()).toBe(false))

  expect(await ask()).not.toBe(first)
  expect(start).toHaveBeenCalledTimes(2)
})

test("a program that can't start refuses its caller and is tried again", async () => {
  const { start, ask } = await opened("process.exit(1)")

  await expect(ask()).rejects.toThrow()
  await expect(ask()).rejects.toThrow()

  expect(start).toHaveBeenCalledTimes(2)
})

test("stopping ends the program", async () => {
  const { gate, start, ask } = await opened()
  await ask()
  const child = start.mock.results[0]?.value
  const ended = once(child, "exit")

  gate.stop()

  await ended
  await expect(ask()).rejects.toThrow()
})
