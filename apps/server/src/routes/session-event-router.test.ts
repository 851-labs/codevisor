import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { EventEnvelope, ExecutionJob, SessionSummary } from "@codevisor/api"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { appendAndPublish, makeEventFanout } from "../server-context.js"
import {
  goalUpdate,
  idleRouteState,
  makeServices,
  markTurnLive,
  run,
  tempDirs,
  waitFor
} from "../test-support.js"
import { makeTurnDispatchListener } from "./prompt-queue.js"
import { makeSessionEventOutbox } from "./session-event-outbox.js"
import { finalAssistantText, makeSessionEventRouter } from "./session-event-router.js"

const setUpRouter = async () => {
  const { agents, services } = await makeServices("server-a")
  const fanout = await run(makeEventFanout)
  const routeState = idleRouteState()
  const outbox = makeSessionEventOutbox(services, fanout, routeState, "server-a")
  const creatorNotices: Array<{ agentId: string; type: string; occurrence: string; text: string }> =
    []
  const remoteCreators = {
    notify: async (
      target: SessionSummary,
      type: string,
      message: { readonly text: string },
      occurrence: string
    ) => {
      creatorNotices.push({ agentId: target.id, type, occurrence, text: message.text })
    },
    flush: async () => undefined
  }
  const router = makeSessionEventRouter(services, outbox, remoteCreators)
  onTestFinished(fanout.subscribe(router.listener))
  onTestFinished(
    fanout.subscribe(makeTurnDispatchListener(services, fanout, routeState, "server-a"))
  )
  const folder = mkdtempSync(join(tmpdir(), "codevisor-event-router-"))
  tempDirs.push(folder)
  const project = await run(services.db.createProject({ folderPath: folder }))
  const chat = async (ownerId?: string) =>
    (
      await run(
        services.db.createSession({
          projectId: project.id,
          harnessId: "codex",
          ...(ownerId === undefined ? {} : { createdByAgentId: ownerId })
        })
      )
    ).id
  const emit = (
    sessionId: string,
    payload: unknown,
    kind: EventEnvelope["kind"] = "session.updated"
  ) => appendAndPublish(services.db, fanout, kind, sessionId, payload)
  const say = (sessionId: string, role: "user" | "assistant", text: string) =>
    emit(sessionId, { role, text }, "session.output")
  const eventPrompts = () =>
    agents.prompts.flatMap(([, input]) =>
      typeof input === "string" && input.startsWith("<codevisor-event") ? [input] : []
    )
  const watch = (subscriberSessionId: string, targetSessionId: string) =>
    run(
      services.db.createSessionSubscription({
        subscriberSessionId,
        targetSessionId,
        events: ["turn_ended"],
        once: false
      })
    )
  const queuedFor = async (sessionId: string) =>
    (await run(services.db.listPromptQueue(sessionId))).map((item) => item.text)
  return {
    services,
    routeState,
    router,
    chat,
    emit,
    say,
    eventPrompts,
    watch,
    queuedFor,
    creatorNotices
  }
}

type Router = Awaited<ReturnType<typeof setUpRouter>>

const ATTENTION_SETTLE_GRACE_MS = 12_000

const subagent = { id: "task-2", description: "Review", status: "running", taskType: "subagent" }

const turn = async (router: Router, sessionId: string, turnId: string, reply: string) => {
  await router.emit(sessionId, { initiatedBy: "user", turnId, turnState: "started" })
  await router.say(sessionId, "assistant", reply)
  await router.emit(sessionId, {
    initiatedBy: "user",
    stopReason: "end_turn",
    turnId,
    turnState: "ended"
  })
}

describe("turn ends", () => {
  it("reports a turn held by an active goal once it settles", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const router = await setUpRouter()
    const watcher = await router.chat()
    const worker = await router.chat()
    await router.watch(watcher, worker)
    markTurnLive(router.services, watcher)

    await router.emit(worker, goalUpdate("active"))
    await turn(router, worker, "turn-1", "Waiting on the review")
    await router.emit(worker, goalUpdate("complete"))
    await router.router.recover()
    const beforeSettle = await router.queuedFor(watcher)
    vi.setSystemTime(new Date(Date.now() + ATTENTION_SETTLE_GRACE_MS))
    await run(router.services.db.settleSessionAttention(worker))
    await router.emit(worker, {}, "session.attention.updated")
    await waitFor(async () => (await router.queuedFor(watcher)).length > 0)

    expect(beforeSettle).toEqual([])
    expect(await router.queuedFor(watcher)).toEqual([
      expect.stringContaining("\nWaiting on the review\n")
    ])
  })

  it("reports a turn right away even while a sub agent keeps running", async () => {
    const router = await setUpRouter()
    const watcher = await router.chat()
    const worker = await router.chat()
    await router.watch(watcher, worker)
    markTurnLive(router.services, watcher)

    await router.emit(worker, { backgroundTasks: [subagent] })
    await turn(router, worker, "turn-1", "Started a review in the background")
    await waitFor(async () => (await router.queuedFor(watcher)).length > 0)

    expect(await router.queuedFor(watcher)).toEqual([
      expect.stringContaining("\nStarted a review in the background\n")
    ])
  })

  it("carries the iPhone builds the turn made ready", async () => {
    const router = await setUpRouter()
    const watcher = await router.chat()
    const worker = await router.chat()
    await router.watch(watcher, worker)
    markTurnLive(router.services, watcher)
    const build = { buildId: "build-7", title: "Beacon", version: "42", expiresAt: 1 }

    await router.emit(worker, { initiatedBy: "user", turnId: "turn-1", turnState: "started" })
    await router.emit(worker, { sessionUpdate: "ios_build", build }, "session.output")
    await turn(router, worker, "turn-1", "Built it")
    await waitFor(async () => (await router.queuedFor(watcher)).length > 0)

    expect(await router.queuedFor(watcher)).toEqual([expect.stringContaining('buildId: "build-7"')])
  })

  it("sends a finished turn it never got to announce when it recovers", async () => {
    const router = await setUpRouter()
    const watcher = await router.chat()
    const worker = await router.chat()
    await router.watch(watcher, worker)
    const append = (payload: object, kind: EventEnvelope["kind"] = "session.updated") =>
      run(router.services.db.appendEvent(kind, worker, payload))

    await append({ initiatedBy: "user", turnId: "turn-1", turnState: "started" })
    await append({ role: "assistant", text: "Finished before the restart" }, "session.output")
    await append({ stopReason: "end_turn", turnId: "turn-1", turnState: "ended" })
    await router.router.recover()
    await waitFor(() => router.eventPrompts().length > 0)
    await router.router.recover()

    expect(router.eventPrompts()).toEqual([
      expect.stringContaining("\nFinished before the restart\n")
    ])
    expect(await run(router.services.db.listFinishedTurns)).toEqual([])
  })

  it("sends what a chat said before a restart once, keyed so another machine hears it once", async () => {
    const router = await setUpRouter()
    const child = await router.chat()
    const append = (payload: object, kind: EventEnvelope["kind"]) =>
      run(router.services.db.appendEvent(kind, child, payload))

    await append({ actionRequiredKind: "question" }, "session.attention.updated")
    await append({ message: "Harness crashed" }, "session.error")
    await router.router.recover()
    await waitFor(() => router.creatorNotices.length === 2)
    await router.router.recover()
    await append({ actionRequiredKind: "question" }, "session.attention.updated")
    await router.router.recover()

    expect(router.creatorNotices.map(({ type, occurrence }) => [type, occurrence])).toEqual([
      ["waiting_for_user", expect.stringMatching(/^announcement-\d+$/)],
      ["errored", expect.stringMatching(/^announcement-\d+$/)]
    ])
    expect(await run(router.services.db.listAnnouncingSessions)).toEqual([])
  })
})

describe("creators on other machines", () => {
  it("hear about a child's turn end, question, and error, the turn end keyed by its revision", async () => {
    const router = await setUpRouter()
    const child = await router.chat()

    await turn(router, child, "turn-1", "Done")
    await waitFor(() => router.creatorNotices.length > 0)
    await router.emit(child, { actionRequiredKind: "question" }, "session.attention.updated")
    await router.emit(child, { message: "Harness crashed" }, "session.error")
    await waitFor(() => router.creatorNotices.length === 3)

    expect(router.creatorNotices.map(({ agentId, type }) => [agentId, type])).toEqual([
      [child, "turn_ended"],
      [child, "waiting_for_user"],
      [child, "errored"]
    ])
    expect(router.creatorNotices[0]!.text).toContain("\nDone\n")
    expect(router.creatorNotices[0]!.occurrence).toMatch(/^\d+$/)
    expect(router.creatorNotices[2]!.text).toContain("Harness crashed")
  })
})

describe("an agent's owner", () => {
  it("hears what the user wrote to the agent, and not what agents or Codevisor wrote", async () => {
    const router = await setUpRouter()
    const owner = await router.chat()
    const child = await router.chat(owner)
    const standsAlone = await router.chat(owner)
    await run(router.services.db.detachSession(standsAlone))
    const write = (sessionId: string, extra: Record<string, unknown>) =>
      router.emit(
        sessionId,
        { role: "user", text: "Use Postgres here", ...extra },
        "session.output"
      )

    await write(child, { sentByAgentId: owner })
    await write(child, { origin: "event" })
    await write(standsAlone, {})
    await write(owner, {})
    await write(child, {})
    await waitFor(() => router.eventPrompts().length > 0)

    expect(router.eventPrompts()).toEqual([
      [
        `<codevisor-event type="session.user_message" agentId="${child}" title="New Session">`,
        "The user wrote to this agent directly. Its next reply answers them, not you:",
        "",
        "Use Postgres here",
        "</codevisor-event>"
      ].join("\n")
    ])
    expect(router.creatorNotices.map(({ agentId, type }) => [agentId, type])).toEqual([
      [child, "user_message"]
    ])
  })
})

describe("busy subscribers", () => {
  it("get an event that came as their turn was starting once it runs", async () => {
    const router = await setUpRouter()
    const watcher = await router.chat()
    const worker = await router.chat()
    await router.watch(watcher, worker)
    markTurnLive(router.services, watcher, "w-1")
    await turn(router, worker, "turn-1", "First pass done")
    await waitFor(async () => (await router.queuedFor(watcher)).length === 1)
    const steered: Array<unknown> = []
    vi.spyOn(router.services.agents, "steer").mockImplementation((_sessionId, input) =>
      Effect.sync(() => {
        steered.push(input)
        return true
      })
    )

    await router.emit(watcher, { initiatedBy: "user", turnId: "w-1", turnState: "started" })
    await waitFor(() => steered.length > 0)

    expect(steered).toEqual([expect.stringContaining("\nFirst pass done\n")])
    expect(router.eventPrompts()).toEqual([])
  })
})

describe("busy subscribers whose harness takes nothing mid-turn", () => {
  it("get a turn end after their own turn, even once the agent has moved on", async () => {
    const router = await setUpRouter()
    const watcher = await router.chat()
    const worker = await router.chat()
    await router.watch(watcher, worker)
    markTurnLive(router.services, watcher, "w-1")

    await turn(router, worker, "turn-1", "First pass done")
    await waitFor(async () => (await router.queuedFor(watcher)).length === 1)
    await router.emit(worker, { initiatedBy: "agent", turnId: "turn-2", turnState: "started" })
    const whileBusy = router.eventPrompts()
    await router.emit(watcher, { turnId: "w-1", turnState: "ended", stopReason: "end_turn" })
    await waitFor(() => router.eventPrompts().length > 0)

    expect(whileBusy).toEqual([])
    expect(router.eventPrompts()).toEqual([expect.stringContaining("\nFirst pass done\n")])
  })

  it("get every event that queued up while they were busy, in order, in one prompt", async () => {
    const router = await setUpRouter()
    const watcher = await router.chat()
    const first = await router.chat()
    const second = await router.chat()
    await router.watch(watcher, first)
    await router.watch(watcher, second)
    markTurnLive(router.services, watcher, "w-1")

    await turn(router, first, "a-1", "one")
    await waitFor(async () => (await router.queuedFor(watcher)).length === 1)
    await turn(router, second, "b-1", "two")
    await waitFor(async () => (await router.queuedFor(watcher)).length === 2)
    await turn(router, first, "a-2", "three")
    await waitFor(async () => (await router.queuedFor(watcher)).length === 3)
    await router.emit(watcher, { turnId: "w-1", turnState: "ended", stopReason: "end_turn" })
    await waitFor(() => router.eventPrompts().length > 0)

    const [delivered, ...rest] = router.eventPrompts()
    expect(rest).toEqual([])
    const positions = ["\none\n", "\ntwo\n", "\nthree\n"].map((reply) => delivered!.indexOf(reply))
    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions.toSorted((left, right) => left - right)).toEqual(positions)
  })
})

describe("finished jobs", () => {
  it("skip a caller that already collected the result but still reach subscribers", async () => {
    const router = await setUpRouter()
    const caller = await router.chat()
    const watcher = await router.chat()
    await run(
      router.services.db.createSessionSubscription({
        subscriberSessionId: watcher,
        targetSessionId: caller,
        events: ["job_finished"],
        once: false
      })
    )
    const job: ExecutionJob = {
      jobId: "j-1",
      sessionId: caller,
      description: "Build",
      state: "completed",
      startedAt: "2026-10-27T00:00:00.000Z",
      elapsedMs: 1,
      running: [],
      logs: [],
      outputPath: "/tmp/j-1.log"
    }

    router.router.onJobFinished({ job, collected: () => true })
    await waitFor(() => router.eventPrompts().length > 0)

    expect(await router.queuedFor(caller)).toEqual([])
    expect(router.eventPrompts()).toEqual([expect.stringContaining('jobId="j-1"')])
  })
})

describe("final assistant text", () => {
  it.each([
    { name: "a reply older than one transcript page", replied: true, steers: 40, expected: "Done" },
    { name: "a transcript with no reply", replied: false, steers: 2, expected: "" },
    {
      name: "a reply behind more than four pages of steers",
      replied: true,
      steers: 129,
      expected: "Done"
    }
  ])("reads $name", async ({ replied, steers, expected }) => {
    const router = await setUpRouter()
    const session = await router.chat()
    if (replied) await turn(router, session, "turn-1", " Done ")
    for (let index = 0; index < steers; index += 1) {
      await router.say(session, "user", `Steer ${index}`)
    }

    expect(await finalAssistantText(router.services, session)).toBe(expected)
  })
})

describe("usage-limit turn ends", () => {
  it("tells subscribers the agent paused at its usage limit instead of sending no final message", async () => {
    const router = await setUpRouter()
    const watcher = await router.chat()
    const worker = await router.chat()
    await run(
      router.services.db.createSessionSubscription({
        subscriberSessionId: watcher,
        targetSessionId: worker,
        events: ["turn_ended"],
        once: false
      })
    )
    const stopDetail = "You've hit your session limit · resets 4:30pm."

    await router.emit(worker, { initiatedBy: "user", turnId: "turn-1", turnState: "started" })
    await router.emit(worker, {
      initiatedBy: "user",
      stopReason: "end_turn",
      stopKind: "usageLimit",
      stopDetail,
      turnId: "turn-1",
      turnState: "ended"
    })
    await waitFor(() => router.eventPrompts().length > 0)

    const [delivered] = router.eventPrompts()
    expect(delivered).toContain('stopReason="end_turn" stopKind="usageLimit"')
    expect(delivered).toContain(`Paused at its usage limit: ${stopDetail}`)
    expect(delivered).not.toContain("(no final message)")
  })
})
