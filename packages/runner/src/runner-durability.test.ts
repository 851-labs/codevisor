import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { RuntimeEvent } from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { openEventJournal, type EventJournal } from "./event-journal.js"
import {
  memoryReceipts,
  run,
  runnerFixture,
  type FakeHarness,
  type RunnerFixture
} from "./test-support.js"

const titleOf = (event: RuntimeEvent): string =>
  typeof event.payload === "object" && event.payload !== null && "title" in event.payload
    ? String(event.payload.title)
    : ""

const scriptedHarness = (
  steps: ReadonlyArray<string | Promise<void>>
): FakeHarness & { readonly emitted: Array<string> } => {
  const emitted: Array<string> = []
  return {
    emitted,
    prompt: async ({ emit }) => {
      for (const step of steps) {
        if (typeof step !== "string") {
          await step
          continue
        }
        await emit(step)
        emitted.push(step)
      }
      return "end_turn"
    }
  }
}

const journalDirectory = (): (() => EventJournal) => {
  const directory = mkdtempSync(join(tmpdir(), "runner-durability-"))
  let open: EventJournal | undefined
  onTestFinished(() => {
    open?.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return () => {
    open?.close()
    open = openEventJournal(directory, { sync: (_fd, done) => done(null) })
    return open
  }
}

const startTurn = async (
  fixture: RunnerFixture,
  sink: (event: RuntimeEvent) => Promise<void> | void
) => {
  const sessionId = await run(
    fixture.runtime.createAgentSession("claude-code", "/work", fixture.routed(sink))
  )
  return run(Effect.result(fixture.runtime.prompt(sessionId, "go")))
}

describe("runner events across dropped connections and restarts", () => {
  it("keeps a turn running through a dropped connection and delivers every event once, in order", async () => {
    const keepGoing = Promise.withResolvers<void>()
    const harness = scriptedHarness(["one", keepGoing.promise, "two", "three", "four"])
    const fixture = runnerFixture(harness, undefined, { reconnect: true })
    const saved: string[] = []
    const firstSaved = Promise.withResolvers<void>()

    const turn = startTurn(fixture, (event) => {
      saved.push(titleOf(event))
      firstSaved.resolve()
    })
    await firstSaved.promise
    fixture.runners[0]?.drop()
    keepGoing.resolve()
    await vi.waitFor(() => expect(harness.emitted).toEqual(["one", "two", "three", "four"]))

    await expect(turn).resolves.toMatchObject({ success: { stopReason: "end_turn" } })
    await vi.waitFor(() => expect(fixture.journal().confirmed()).toBe(4))
    expect(saved).toEqual(["one", "two", "three", "four"])
    expect(fixture.runners).toHaveLength(1)
  })

  it("never saves an event twice when its confirmation is lost in a drop", async () => {
    const harness = scriptedHarness(["one", "two", "three"])
    const fixture = runnerFixture(harness, undefined, { reconnect: true })
    const saved: string[] = []
    const savingTwo = Promise.withResolvers<void>()
    const finishTwo = Promise.withResolvers<void>()

    const turn = startTurn(fixture, (event) => {
      saved.push(titleOf(event))
      if (titleOf(event) !== "two") return undefined
      savingTwo.resolve()
      return finishTwo.promise
    })
    await savingTwo.promise
    fixture.runners[0]?.drop()
    finishTwo.resolve()

    await expect(turn).resolves.toMatchObject({ success: { stopReason: "end_turn" } })
    await vi.waitFor(() => expect(fixture.journal().confirmed()).toBe(3))
    expect(saved).toEqual(["one", "two", "three"])
  })

  it("delivers a stopped runner's backlog through its replacement before failing the turn", async () => {
    const harness = scriptedHarness(["one", "two", "three", new Promise<void>(() => undefined)])
    const fixture = runnerFixture(harness, undefined, { journal: journalDirectory() })
    const log: string[] = []
    const releaseOne = Promise.withResolvers<void>()
    const savingOne = Promise.withResolvers<void>()

    const turn = startTurn(fixture, (event) => {
      log.push(titleOf(event))
      if (titleOf(event) !== "one") return undefined
      savingOne.resolve()
      return releaseOne.promise
    }).then((result) => {
      log.push("turn failed")
      return result
    })
    await savingOne.promise
    await vi.waitFor(() => expect(harness.emitted).toEqual(["one", "two", "three"]))
    fixture.runners[0]?.stop()
    releaseOne.resolve()

    await expect(turn).resolves.toMatchObject({
      failure: { message: "The runner stopped before it answered" }
    })
    expect(log).toEqual(["one", "two", "three", "turn failed"])
    expect(fixture.runners).toHaveLength(2)
    expect(fixture.journal().read(0, 10)).toEqual([])
  })

  it("saves a backlog once after the server restarts, skipping what the old server saved", async () => {
    const journals = journalDirectory()
    const receipts = memoryReceipts()
    const harness = scriptedHarness(["one", "two", "three", new Promise<void>(() => undefined)])
    const savedByFirst: string[] = []
    const firstServer: RunnerFixture = runnerFixture(harness, undefined, {
      journal: journals,
      receipts: {
        applied: receipts.applied,
        record: async (journal, route, seq) => {
          await receipts.record(journal, route, seq)
          if (seq === 2) firstServer.runners[0]?.stop()
        }
      }
    })
    void startTurn(firstServer, async (event) => {
      if (titleOf(event) === "three") await new Promise<void>(() => undefined)
      savedByFirst.push(titleOf(event))
    })
    await vi.waitFor(() => expect(firstServer.runners[0]?.stopped()).toBe(true))
    firstServer.runner.close()
    expect(savedByFirst).toEqual(["one", "two"])
    expect(firstServer.journal().confirmed()).toBeLessThan(2)

    const savedBySecond: string[] = []
    const secondServer = runnerFixture(scriptedHarness([]), undefined, {
      journal: journals,
      receipts
    })
    secondServer.routed((event) => {
      savedBySecond.push(titleOf(event))
    })
    await secondServer.runner.events.delivered()

    expect(savedBySecond).toEqual(["three"])
    expect(secondServer.journal().read(0, 10)).toEqual([])
  })
})
