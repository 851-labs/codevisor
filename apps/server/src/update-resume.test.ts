import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { DatabaseError } from "@codevisor/db"
import { Effect } from "effect"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { makeFilePausedTurnStore, type PausedTurn } from "./paused-turns.js"
import { queueRestartResumeOnce, restartNotice, updateResumeNotice } from "./restart-notice.js"
import { withNativeTurnResume } from "./restart-test-support.js"
import { drainPromptQueue } from "./routes/prompt-queue.js"
import { makeEventFanout } from "./server-context.js"
import {
  archiveSessionViaWorkspace,
  idleRouteState,
  makeServices,
  markTurnEnded,
  markTurnLive,
  run,
  tempDirs,
  waitFor
} from "./test-support.js"
import { markPausingForUpdate, withUpdatePauseStop } from "./update-pauses.js"
import {
  continueAfterUpdate,
  makeUpdateResumer,
  LONGEST_WAKE_MS,
  NATIVE_RESUME_START_MS,
  WOKEN_TOGETHER
} from "./update-resume.js"

const pausedAt = "2026-10-20T00:00:00.000Z"

const paused = (...sessionIds: ReadonlyArray<string>): ReadonlyArray<PausedTurn> =>
  sessionIds.map((sessionId) => ({ sessionId, turnId: `turn-${sessionId}`, pausedAt }))

const makeStorePath = (): string => {
  const root = mkdtempSync(join(tmpdir(), "codevisor-paused-"))
  tempDirs.push(root)
  return join(root, "paused-for-update.json")
}

const makeHarness = (path = makeStorePath()) => {
  const pausedTurns = makeFilePausedTurnStore(path)
  const continued: Array<string> = []
  const logs: Array<string> = []
  const speakers = new Map<string, () => void>()
  const resumer = makeUpdateResumer({
    pausedTurns,
    continueSession: async ({ sessionId }) => {
      if (sessionId === "broken") throw new Error("session is gone")
      continued.push(sessionId)
      return sessionId.startsWith("asks") ? "left" : "woken"
    },
    watchTurnStart: (sessionId) => {
      const { promise, resolve } = Promise.withResolvers<boolean>()
      speakers.set(sessionId, () => resolve(true))
      return { within: () => promise, stop: () => speakers.delete(sessionId) }
    },
    log: (line) => logs.push(line)
  })
  const speaks = async (sessionId: string) => {
    speakers.get(sessionId)?.()
    await vi.advanceTimersByTimeAsync(0)
  }
  return { path, pausedTurns, continued, logs, resumer, speaks }
}

const pendingIds = (harness: ReturnType<typeof makeHarness>): ReadonlyArray<string> =>
  harness.pausedTurns.read().map((turn) => turn.sessionId)

describe("update resumer", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }))
  afterEach(() => vi.useRealTimers())

  it("wakes the next chat as soon as one of the first speaks", async () => {
    const harness = makeHarness()
    harness.pausedTurns.add(paused("a", "b", "c", "d", "e"))

    harness.resumer.resume(harness.pausedTurns.read())
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.continued).toEqual(["a", "b", "c"])
    expect(harness.continued).toHaveLength(WOKEN_TOGETHER)

    await harness.speaks("b")
    expect(harness.continued).toEqual(["a", "b", "c", "d"])
    await harness.speaks("a")
    expect(harness.continued).toEqual(["a", "b", "c", "d", "e"])
    expect(pendingIds(harness)).toEqual([])
    expect(harness.logs).toEqual(["Continuing 5 chat(s) paused for the update"])
  })

  it("lets slow chats hold the others up for three seconds at most", async () => {
    const harness = makeHarness()
    harness.pausedTurns.add(paused("a", "b", "c", "d"))

    harness.resumer.resume(harness.pausedTurns.read())
    await vi.advanceTimersByTimeAsync(LONGEST_WAKE_MS - 1)
    expect(harness.continued).toEqual(["a", "b", "c"])
    await vi.advanceTimersByTimeAsync(1)
    expect(harness.continued).toEqual(["a", "b", "c", "d"])
  })

  it("keeps no place for a chat that stays as it is", async () => {
    const harness = makeHarness()
    harness.pausedTurns.add(paused("asks-1", "asks-2", "asks-3", "a"))

    harness.resumer.resume(harness.pausedTurns.read())
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.continued).toEqual(["asks-1", "asks-2", "asks-3", "a"])
  })

  it("drops a chat's continue when the user stops it first", async () => {
    const harness = makeHarness()
    harness.pausedTurns.add(paused("a", "b", "c", "d"))
    harness.resumer.resume(harness.pausedTurns.read())
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.resumer.isPending("d")).toBe(true)

    harness.resumer.cancel("d")
    harness.resumer.cancel("never-paused")

    expect(harness.resumer.isPending("d")).toBe(false)
    expect(pendingIds(harness)).toEqual([])
    await vi.advanceTimersByTimeAsync(LONGEST_WAKE_MS * 2)
    expect(harness.continued).toEqual(["a", "b", "c"])
  })

  it("keeps waiting continues on disk when the server stops before they fire", async () => {
    const first = makeHarness()
    first.pausedTurns.add(paused("a", "b", "c", "d"))
    first.resumer.resume(first.pausedTurns.read())
    await vi.advanceTimersByTimeAsync(0)

    first.resumer.close()
    await vi.advanceTimersByTimeAsync(LONGEST_WAKE_MS)
    expect(first.continued).toEqual(["a", "b", "c"])

    const second = makeHarness(first.path)
    second.resumer.resume(second.pausedTurns.read())
    second.resumer.resume(second.pausedTurns.read())
    await vi.advanceTimersByTimeAsync(0)
    expect(second.continued).toEqual(["d"])
    expect(pendingIds(second)).toEqual([])
  })

  it("forgets a continue that fails instead of retrying it on every boot", async () => {
    const harness = makeHarness()
    harness.pausedTurns.add(paused("broken"))

    harness.resumer.resume(harness.pausedTurns.read())
    await vi.advanceTimersByTimeAsync(0)

    expect(pendingIds(harness)).toEqual([])
    expect(harness.logs).toContain("Could not continue broken after the update: session is gone")
  })

  it("treats an unreadable paused-turn file as nothing to resume", () => {
    const harness = makeHarness()
    writeFileSync(harness.path, "{not json")
    expect(harness.pausedTurns.read()).toEqual([])
    writeFileSync(harness.path, JSON.stringify({ turns: [{ sessionId: 7 }] }))
    expect(harness.pausedTurns.read()).toEqual([])
  })
})

const makeProjectFolder = (): string => {
  const root = mkdtempSync(join(tmpdir(), "codevisor-continue-"))
  tempDirs.push(root)
  return root
}

const makeChat = async () => {
  const { agents, services } = await makeServices("server-a")
  const fanout = await run(makeEventFanout)
  const idle = idleRouteState()
  const routeState = {
    ...idle,
    restart: { ...idle.restart, isActive: () => true, gates: () => true }
  }
  const project = await run(
    services.db.createProject({ folderPath: makeProjectFolder(), name: "Repo" })
  )
  const session = await run(
    services.db.createSession({
      agentSessionId: "agent-paused",
      harnessId: "codex",
      projectId: project.id,
      title: "Paused"
    })
  )
  await run(services.db.createPromptQueueItem(session.id, "queued earlier"))
  const queuedTexts = async () =>
    (await run(services.db.listPromptQueue(session.id))).map((item) => item.text)
  const continueChat = (stoppedTasks?: ReadonlyArray<string>, resumesInterruptedTurn?: true) =>
    continueAfterUpdate(services, fanout, routeState, "server-a", {
      sessionId: session.id,
      pausedAt,
      ...(stoppedTasks === undefined ? {} : { stoppedTasks }),
      ...(resumesInterruptedTurn === undefined ? {} : { resumesInterruptedTurn })
    })
  return { agents, fanout, services, routeState, project, session, queuedTexts, continueChat }
}

describe("continuing a paused chat", () => {
  it("lists the background tasks the update stopped in the notice", async () => {
    const chat = await makeChat()

    await chat.continueChat(["npm run dev", "Monitor CI"])

    const queue = await run(chat.services.db.listPromptQueue(chat.session.id))
    expect(queue.map((item) => [item.text, item.origin])).toEqual([
      [updateResumeNotice(["npm run dev", "Monitor CI"]), "system"],
      ["queued earlier", undefined]
    ])
  })

  it("tells a chat paused for a move where its files were and where they are now", async () => {
    const chat = await makeChat()

    await continueAfterUpdate(chat.services, chat.fanout, chat.routeState, "server-a", {
      sessionId: chat.session.id,
      pausedAt,
      move: {
        root: "/Users/me/codevisor",
        from: "/Users/me/codevisor",
        to: "/Volumes/T7/codevisor",
        completed: true
      }
    })

    const [notice] = await chat.queuedTexts()
    expect(notice).toContain("moved its workspaces and cloned projects to another disk")
    expect(notice).toContain("Old location: /Users/me/codevisor\n")
    expect(notice).toContain("New location: /Volumes/T7/codevisor\n")
  })

  it("does not add a continue behind a restart notice crash recovery already queued", async () => {
    const chat = await makeChat()
    const notice = restartNotice(["Monitor CI"])
    await queueRestartResumeOnce(chat.services, chat.session.id, notice)

    await chat.continueChat(["Monitor CI"])

    expect(await chat.queuedTexts()).toEqual([notice, "queued earlier"])
  })

  it("closes a harness that doesn't start the interrupted turn in time, then sends the notice", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const chat = await makeChat()
    const native = withNativeTurnResume(chat.agents, { startsTurn: false })

    const continuing = chat.continueChat(["Monitor CI"], true)
    await waitFor(() => native.resumes.length === 1)
    await vi.advanceTimersByTimeAsync(NATIVE_RESUME_START_MS)
    await continuing
    vi.useRealTimers()

    expect(native.resumes).toEqual([
      { notice: updateResumeNotice(["Monitor CI"]), stoppedTasks: ["Monitor CI"] }
    ])
    expect(chat.agents.closes).toEqual(["agent-paused"])
    expect(await chat.queuedTexts()).toEqual([updateResumeNotice(["Monitor CI"]), "queued earlier"])
  })

  it("doesn't tell a harness twice that continued although opening its chat failed", async () => {
    const chat = await makeChat()
    const native = withNativeTurnResume(chat.agents)
    vi.spyOn(chat.services.db, "saveSessionRuntimeState").mockReturnValue(
      Effect.fail(new DatabaseError({ operation: "saveSessionRuntimeState", message: "busy" }))
    )

    await chat.continueChat([], true)

    expect(native.resumes).toHaveLength(1)
    expect(chat.agents.closes).toEqual([])
    expect(await chat.queuedTexts()).toEqual(["queued earlier"])
  })

  it("sends the notice instead of a native resume when the chat's agent is already running", async () => {
    const chat = await makeChat()
    const native = withNativeTurnResume(chat.agents)
    chat.agents.sinks.set("agent-paused", async () => undefined)

    await chat.continueChat([], true)

    expect(native.resumes).toEqual([])
    expect(await chat.queuedTexts()).toEqual([updateResumeNotice([]), "queued earlier"])
  })

  it("holds queued work for a chat until its continue fires", async () => {
    const chat = await makeChat()
    let pending = true
    const routeState = {
      ...chat.routeState,
      restart: idleRouteState().restart,
      updateResume: { ...chat.routeState.updateResume, isPending: () => pending }
    }
    const drain = () =>
      drainPromptQueue(chat.services, chat.fanout, routeState, "server-a", chat.session.id)

    await drain()
    expect(await chat.queuedTexts()).toEqual(["queued earlier"])

    pending = false
    await drain()
    expect(await chat.queuedTexts()).toEqual([])
  })

  it("leaves a chat alone once it is running again or archived", async () => {
    const chat = await makeChat()
    markTurnLive(chat.services, chat.session.id)
    await chat.continueChat()
    expect(await chat.queuedTexts()).toEqual(["queued earlier"])

    markTurnEnded(chat.services, chat.session.id)
    await archiveSessionViaWorkspace(chat.services, chat.project.id, chat.session.id)
    await chat.continueChat()
    expect(await chat.queuedTexts()).toEqual(["queued earlier"])
  })

  it("marks every turn end of a paused chat until its continue, without overriding a harness stop kind", async () => {
    const chat = await makeChat()
    const { services } = chat
    const sessionId = chat.session.id
    const ended = { initiatedBy: "user", turnId: "turn-1", turnState: "ended" }
    const event = { kind: "session.updated" as const, subjectId: "agent", payload: ended }
    const pausedEnd = { ...ended, stopKind: "pausedForUpdate" }
    expect(withUpdatePauseStop(services, sessionId, event, ended)).toBe(event)

    markPausingForUpdate(services, sessionId)
    expect(withUpdatePauseStop(services, sessionId, event, ended).payload).toEqual(pausedEnd)
    expect(withUpdatePauseStop(services, sessionId, event, ended).payload).toEqual(pausedEnd)
    const signedOut = { ...ended, stopKind: "authRequired" }
    const signedOutEvent = { ...event, payload: signedOut }
    expect(withUpdatePauseStop(services, sessionId, signedOutEvent, signedOut)).toBe(signedOutEvent)

    await chat.continueChat()
    expect(withUpdatePauseStop(services, sessionId, event, ended)).toBe(event)
  })
})
