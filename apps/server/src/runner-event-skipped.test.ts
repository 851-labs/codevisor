import { mkdtempSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { RuntimeEvent } from "@codevisor/agent-runtime"
import { openEventJournal } from "@codevisor/runner"
import { expect, it, onTestFinished, vi } from "vitest"

import { startRunner } from "./runner-boot.js"
import { deliverRunnerEvents } from "./runner-event-routes.js"
import { makeEventFanout } from "./server.js"
import { makeServices, run, tempDirs } from "./test-support.js"

const temporaryFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-event-skipped-"))
  tempDirs.push(folder)
  return folder
}

const output = (text: string): RuntimeEvent => ({
  kind: "session.output",
  subjectId: "agent-1",
  payload: { text }
})

it("skips an event that a deleted chat left behind, and saves the next one", async () => {
  const { services } = await makeServices("test")
  const project = await run(services.db.createProject({ folderPath: temporaryFolder() }))
  const newChat = () => run(services.db.createSession({ projectId: project.id, harnessId: "kilo" }))
  const [deleted, other] = [await newChat(), await newChat()]
  await run(services.db.deleteSession(deleted.id))
  const dataDir = temporaryFolder()
  const left = openEventJournal(join(dataDir, "runner-events"))
  await left.append(deleted.id, output("the question is over"))
  await left.append(other.id, output("an answer"))
  left.close()
  const runner = startRunner({
    dataDir,
    refreshLocalEnvironment: () => Promise.resolve(),
    launchEnvironment: (env) => Promise.resolve(env),
    terminalEnvironment: (env) => env,
    desktopResumed: () => Promise.resolve(),
    onTerminalsRestoring: () => undefined
  })
  onTestFinished(runner.close)
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
  onTestFinished(() => logged.mockRestore())

  await deliverRunnerEvents(
    { ...services, runnerEvents: runner.events },
    await run(makeEventFanout),
    "test"
  )

  const receipts = () => run(services.db.readRunnerEventReceipts(left.id))
  await vi.waitFor(async () => expect((await receipts()).get(other.id)).toBe(2))
  expect(logged.mock.calls.flat()).toContain(
    `[runner] Skipped an event of chat ${deleted.id}, which no longer exists`
  )
  await vi.waitFor(() =>
    expect(
      readdirSync(join(dataDir, "runner-events")).filter((name) => name.endsWith(".events"))
    ).toEqual([])
  )
}, 60_000)
