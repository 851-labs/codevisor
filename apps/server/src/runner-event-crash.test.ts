import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { RuntimeEvent } from "@codevisor/agent-runtime"
import { openEventJournal } from "@codevisor/runner"
import { describe, expect, it, onTestFinished } from "vitest"

import { saveSessionEvent } from "./routes/session-events.js"
import { startRunner } from "./runner-boot.js"
import { deliverRunnerEvents } from "./runner-event-routes.js"
import { makeEventFanout } from "./server.js"
import { makeServices, run, tempDirs } from "./test-support.js"

const savingScript = `
const [dbUrl, effectUrl, filename, journal, sessionId, crash] = process.argv.slice(2)
const { makeDatabase } = await import(dbUrl)
const { Effect } = await import(effectUrl)
const db = await Effect.runPromise(makeDatabase({ filename, serverId: "test" }))
await Effect.runPromise(db.writeTogether(() => {
  Effect.runSync(db.appendEvent("session.output", sessionId, { text: "crash check" }))
  if (crash === "between") process.kill(process.pid, "SIGKILL")
  Effect.runSync(db.recordRunnerEventReceipt(journal, sessionId, 1))
}))
if (crash === "after") process.kill(process.pid, "SIGKILL")
`

const output: RuntimeEvent = {
  kind: "session.output",
  subjectId: "agent-1",
  payload: { text: "crash check" }
}

const crashWhileSaving = (args: ReadonlyArray<string>): NodeJS.Signals | null => {
  const scripts = mkdtempSync(join(tmpdir(), "event-crash-script-"))
  onTestFinished(() => rmSync(scripts, { recursive: true, force: true }))
  const script = join(scripts, "save.mjs")
  writeFileSync(script, savingScript)
  const dbUrl = import.meta.resolve("@codevisor/db")
  const effectUrl = import.meta.resolve("effect")
  return spawnSync(process.execPath, [script, dbUrl, effectUrl, ...args]).signal
}

describe("a server crash while saving a runner event", () => {
  it.each([
    ["between the event and its receipt", "between", 0],
    ["after both are saved, before the runner hears", "after", 1]
  ])(
    "saves the event exactly once when the server dies %s",
    async (_when, crash, survived) => {
      const { services } = await makeServices("test")
      const databaseDir = tempDirs.at(-1) ?? ""
      const folder = mkdtempSync(join(tmpdir(), "codevisor-event-crash-"))
      tempDirs.push(folder)
      const project = await run(services.db.createProject({ folderPath: folder }))
      const session = await run(
        services.db.createSession({ projectId: project.id, harnessId: "kilo" })
      )
      const dataDir = mkdtempSync(join(tmpdir(), "codevisor-event-crash-data-"))
      tempDirs.push(dataDir)
      const left = openEventJournal(join(dataDir, "runner-events"))
      await left.append(session.id, output)
      const journal = left.id
      left.close()
      const saved = async () => {
        const batch = await run(services.db.readSyncBatch(0, session.id))
        return batch.events.filter((event) => JSON.stringify(event.payload).includes("crash check"))
          .length
      }

      const signal = crashWhileSaving([
        join(databaseDir, "codevisor.sqlite"),
        journal,
        session.id,
        crash
      ])
      expect(signal).toBe("SIGKILL")
      expect(await saved()).toBe(survived)

      const runner = startRunner({
        dataDir,
        refreshLocalEnvironment: () => Promise.resolve(),
        launchEnvironment: (env) => Promise.resolve(env),
        terminalEnvironment: (env) => env,
        desktopResumed: () => Promise.resolve(),
        onTerminalsRestoring: () => undefined
      })
      onTestFinished(runner.close)
      await deliverRunnerEvents(
        { ...services, runnerEvents: runner.events },
        await run(makeEventFanout),
        "test"
      )

      expect(await saved()).toBe(1)
      expect(await run(services.db.readRunnerEventReceipts(journal))).toEqual(
        new Map([[session.id, 1]])
      )
    },
    30_000
  )

  it("writes nothing for an event whose receipt can't be written with it", async () => {
    const { services } = await makeServices("test")
    const folder = mkdtempSync(join(tmpdir(), "codevisor-event-crash-"))
    tempDirs.push(folder)
    const project = await run(services.db.createProject({ folderPath: folder }))
    const session = await run(
      services.db.createSession({ projectId: project.id, harnessId: "kilo" })
    )
    const context = {
      services,
      fanout: await run(makeEventFanout),
      serverId: "test",
      sessionId: session.id
    }
    const before = (await run(services.db.readSyncBatch(0, session.id))).events.length

    await expect(
      saveSessionEvent(context, output, () => {
        throw new Error("The server died")
      })
    ).rejects.toThrow()

    expect((await run(services.db.readSyncBatch(0, session.id))).events).toHaveLength(before)
  })
})
