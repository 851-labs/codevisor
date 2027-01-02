import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { RuntimeEvent } from "@codevisor/agent-runtime"
import { openEventJournal, WINDOW_EVENTS, type EventDestinations } from "@codevisor/runner"
import { expect, it, onTestFinished, vi } from "vitest"

import { startRunner } from "./runner-boot.js"

const temporaryFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "runner-backlog-"))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true, maxRetries: 20 }))
  return folder
}

const runnerOn = (dataDir: string) => {
  const runner = startRunner({
    dataDir,
    refreshLocalEnvironment: () => Promise.resolve(),
    launchEnvironment: (env) => Promise.resolve(env),
    terminalEnvironment: (env) => env,
    desktopResumed: () => Promise.resolve(),
    onTerminalsRestoring: () => undefined
  })
  onTestFinished(runner.close)
  return runner
}

const memoryDestinations = (deleted?: string) => {
  const saved: Array<readonly [string, unknown]> = []
  const skipped: Array<unknown> = []
  const receipts = new Map<string, number>()
  const destinations: EventDestinations = {
    sinkFor: (route) => (event) => {
      if (route === deleted) throw new Error(`Session not found: ${route}`)
      saved.push([route, event.payload])
    },
    exists: async (route) => route !== deleted,
    onSkipped: (event) => skipped.push(event),
    onLate: () => undefined,
    receipts: {
      applied: () => Promise.resolve(new Map(receipts)),
      record: (_journal, route, seq) => {
        receipts.set(route, seq)
      }
    }
  }
  return { saved, skipped, receipts, destinations }
}

const output = (text: string): RuntimeEvent => ({
  kind: "session.output",
  subjectId: "agent-1",
  payload: { text }
})

it("delivers the events a stopped runner left on disk when the next runner starts", async () => {
  const dataDir = temporaryFolder()
  const left = openEventJournal(join(dataDir, "runner-events"))
  await left.append("chat-1", output("one"))
  await left.append("chat-2", output("elsewhere"))
  await left.append("chat-1", output("two"))
  left.close()

  const { saved, receipts, destinations } = memoryDestinations()
  const runner = runnerOn(dataDir)
  runner.events.deliverTo(destinations)
  await runner.events.delivered()

  expect(saved).toEqual([
    ["chat-1", { text: "one" }],
    ["chat-2", { text: "elsewhere" }],
    ["chat-1", { text: "two" }]
  ])
  expect(receipts).toEqual(
    new Map([
      ["chat-1", 3],
      ["chat-2", 2]
    ])
  )
  await vi.waitFor(() =>
    expect(
      readdirSync(join(dataDir, "runner-events")).filter((name) => name.endsWith(".events"))
    ).toEqual([])
  )
}, 30_000)

it("frees a server that an event of a deleted chat has stopped", async () => {
  const dataDir = temporaryFolder()
  const left = openEventJournal(join(dataDir, "runner-events"))
  const behind = 3 * WINDOW_EVENTS
  await Promise.all([
    left.append("deleted", output("the question is over")),
    ...Array.from({ length: behind }, (_, index) => left.append("chat-1", output(`${index}`)))
  ])
  left.close()
  const { saved, skipped, destinations } = memoryDestinations("deleted")
  const runner = runnerOn(dataDir)

  runner.events.deliverTo(destinations)
  await runner.events.delivered()

  expect(saved).toHaveLength(behind)
  expect(skipped).toEqual([{ route: "deleted", waitedBefore: behind + 1 }])
}, 60_000)
