import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { RuntimeEvent } from "@codevisor/agent-runtime"
import { openEventJournal } from "@codevisor/runner"
import { expect, it, onTestFinished, vi } from "vitest"

import { startRunner } from "./runner-boot.js"

const output = (text: string): RuntimeEvent => ({
  kind: "session.output",
  subjectId: "agent-1",
  payload: { text }
})

it("delivers the events a stopped runner left on disk when the next runner starts", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "runner-backlog-"))
  onTestFinished(() => rmSync(dataDir, { recursive: true, force: true }))
  const left = openEventJournal(join(dataDir, "runner-events"))
  await left.append("chat-1", output("one"))
  await left.append("chat-2", output("elsewhere"))
  await left.append("chat-1", output("two"))
  left.close()

  const saved: Array<readonly [string, unknown]> = []
  const receipts = new Map<string, number>()
  const runner = startRunner({
    dataDir,
    refreshLocalEnvironment: () => Promise.resolve(),
    launchEnvironment: (env) => Promise.resolve(env),
    terminalEnvironment: (env) => env,
    desktopResumed: () => Promise.resolve(),
    onTerminalsRestoring: () => undefined
  })
  onTestFinished(runner.close)
  runner.events.deliverTo({
    sinkFor: (route) => (event) => {
      saved.push([route, event.payload])
    },
    receipts: {
      applied: () => Promise.resolve(new Map(receipts)),
      record: (_journal, route, seq) => {
        receipts.set(route, seq)
        return Promise.resolve()
      }
    }
  })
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
