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

const titleOf = (event: RuntimeEvent): string => {
  if (typeof event.payload !== "object" || event.payload === null) return ""
  if ("title" in event.payload) return String(event.payload.title)
  if ("turnState" in event.payload) return `turn ${String(event.payload.turnState)}`
  return ""
}

type Step = string | Readonly<Record<string, unknown>> | Promise<void>

const scriptedHarness = (
  steps: ReadonlyArray<Step>
): FakeHarness & { readonly emitted: Array<string> } => {
  const emitted: Array<string> = []
  return {
    emitted,
    prompt: async ({ emit }) => {
      for (const step of steps) {
        if (step instanceof Promise) {
          await step
          continue
        }
        await emit(step)
        emitted.push(typeof step === "string" ? step : `turn ${String(step.turnState)}`)
      }
      return "end_turn"
    }
  }
}

const turnUpdate = (
  turnState: "started" | "ended",
  initiatedBy: "user" | "agent",
  turnId: string
): Readonly<Record<string, unknown>> => ({
  initiatedBy,
  turnId,
  turnState,
  ...(turnState === "ended" ? { stopReason: "end_turn" } : {})
})

const stopRunnerWhileSaving = async (steps: ReadonlyArray<Step>) => {
  const harness = scriptedHarness([...steps, new Promise<void>(() => undefined)])
  const fixture = runnerFixture(harness, undefined, { journal: journalDirectory() })
  const log: string[] = []
  const releaseFirst = Promise.withResolvers<void>()
  const savingFirst = Promise.withResolvers<void>()
  let first = true

  const result = startTurn(fixture, (event) => {
    log.push(titleOf(event))
    if (!first) return undefined
    first = false
    savingFirst.resolve()
    return releaseFirst.promise
  }).then((settled) => {
    log.push("prompt settled")
    return settled
  })
  await savingFirst.promise
  await vi.waitFor(() => expect(harness.emitted).toHaveLength(steps.length))
  fixture.runners[0]?.stop()
  releaseFirst.resolve()
  return { result: await result, log, fixture }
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
    const { result, log, fixture } = await stopRunnerWhileSaving(["one", "two", "three"])

    expect(result).toMatchObject({ failure: { message: "The runner stopped before it answered" } })
    expect(log).toEqual(["one", "two", "three", "prompt settled"])
    expect(fixture.runners).toHaveLength(2)
    expect(fixture.journal().read(0, 10)).toEqual([])
  })

  it("answers the prompt from its saved turn end when the runner stops before answering", async () => {
    const { result, log } = await stopRunnerWhileSaving([
      turnUpdate("started", "user", "t1"),
      "one",
      turnUpdate("ended", "user", "t1")
    ])

    expect(result).toMatchObject({ success: { stopReason: "end_turn" } })
    expect(log).toEqual(["turn started", "one", "turn ended", "prompt settled"])
  })

  it("doesn't answer the prompt from an agent's own turn ending", async () => {
    const { result } = await stopRunnerWhileSaving([
      turnUpdate("started", "agent", "t0"),
      turnUpdate("ended", "agent", "t0")
    ])

    expect(result).toMatchObject({ failure: { message: "The runner stopped before it answered" } })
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
        record: (journal, route, seq) => {
          receipts.record(journal, route, seq)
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
