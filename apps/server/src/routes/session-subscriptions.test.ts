import {
  decode,
  SessionSubscription,
  SessionSubscriptionList,
  SessionSummary,
  TranscriptPage
} from "@codevisor/api"
import { describe, expect, it } from "vitest"

import { updateResumeNotice } from "../restart-notice.js"
import { pauseForUpdate, restartStatePaths, stopServer } from "../restart-test-support.js"
import { askedQuestion, questionEvent } from "../test-support-questions.js"
import {
  archiveSessionViaWorkspace,
  jsonRequest,
  run,
  startWithApp,
  waitFor
} from "../test-support.js"
import { setUp, type Running } from "./bot-test-support.js"

const post = (running: Running, path: string, body: Record<string, unknown>) =>
  jsonRequest(running.server, path, { body: JSON.stringify(body), method: "POST" })

const startServer = async (configOverrides: Parameters<typeof setUp>[0] = {}) => {
  const running = await setUp(configOverrides)
  await running.addProject("api-project", "api")
  return running
}

const createChat = async (running: Running, title: string, extra: Record<string, unknown> = {}) =>
  decode(SessionSummary)(
    (
      await post(running, "/v1/sessions", {
        projectId: "api-project",
        harnessId: "codex",
        title,
        ...extra
      })
    ).body
  ).id

const subscribe = async (running: Running, subscriberId: string, body: Record<string, unknown>) =>
  decode(SessionSubscription)(
    (await post(running, `/v1/sessions/${subscriberId}/subscriptions`, body)).body
  )

const prompt = (running: Running, sessionId: string, text: string, sentByAgentId?: string) =>
  post(running, `/v1/sessions/${sessionId}/prompt`, {
    text,
    ...(sentByAgentId === undefined ? {} : { sentByAgentId })
  })

const isRestartNoticeText = (input: string): boolean =>
  input.startsWith('<codevisor-event type="session.restarted">')

const eventPrompts = (running: Running) =>
  running.agents.prompts.flatMap(([, input]) =>
    typeof input === "string" && input.startsWith("<codevisor-event") && !isRestartNoticeText(input)
      ? [{ input }]
      : []
  )

const holdTurn = async (running: Running, sessionId: string, sentByAgentId?: string) => {
  const before = running.agents.prompts.length
  await prompt(running, sessionId, "prompt until cancelled", sentByAgentId)
  await waitFor(() => running.agents.prompts.length > before)
}

const finishTurn = async (running: Running, sessionId: string, sentByAgentId?: string) => {
  const before = running.agents.prompts.length
  await prompt(running, sessionId, "work", sentByAgentId)
  await waitFor(() => running.agents.prompts.length > before)
}

const transcript = async (running: Running, sessionId: string) =>
  decode(TranscriptPage)(
    (await jsonRequest(running.server, `/v1/sessions/${sessionId}/transcript`)).body
  )

const hiddenEvents = async (running: Running, sessionId: string) =>
  (await transcript(running, sessionId)).items
    .filter((item) => item.origin === "event")
    .map((item) => item.text)

const queuedTexts = async (running: Running, sessionId: string) =>
  (await run(running.services.db.listPromptQueue(sessionId))).map((item) => item.text)

const shellTask = { id: "task-1", description: "npm test", status: "running", taskType: "shell" }

const newestAgent = (running: Running) => {
  const id = running.agents.prompts.at(-1)![0]
  return { id, emit: running.agents.sinks.get(id)! }
}

type Agent = ReturnType<typeof newestAgent>

const emitTasks = async (agent: Agent, backgroundTasks: ReadonlyArray<unknown>) =>
  agent.emit({
    kind: "session.updated",
    subjectId: agent.id,
    payload: { backgroundTasks }
  })

const followUpTurnAfterTasks = async (agent: Agent, reply: string) => {
  const turn = { initiatedBy: "agent", turnId: "follow-up" }
  await agent.emit({
    kind: "session.updated",
    subjectId: agent.id,
    payload: { ...turn, turnState: "started" }
  })
  await emitTasks(agent, [])
  await agent.emit({
    kind: "session.output",
    subjectId: agent.id,
    payload: { role: "assistant", text: reply }
  })
  await agent.emit({
    kind: "session.updated",
    subjectId: agent.id,
    payload: { ...turn, stopReason: "end_turn", turnState: "ended" }
  })
}

describe("session event subscriptions", () => {
  it("wakes an idle subscriber with a hidden one-shot event and then forgets the subscription", async () => {
    const running = await startServer()
    const watcher = await createChat(running, "Watcher")
    const worker = await createChat(running, "Fix login", { createdByAgentId: watcher })
    const subscription = await subscribe(running, watcher, { targetSessionId: worker, once: true })

    await finishTurn(running, worker, watcher)
    await waitFor(() => eventPrompts(running).length === 1)

    const delivered = eventPrompts(running)[0]!.input
    expect(delivered).toContain(
      `<codevisor-event type="session.turn_ended" agentId="${worker}" title="Fix login"`
    )
    expect(delivered).toContain(`subscriptionId="${subscription.id}"`)
    const held = decode(SessionSubscriptionList)(
      (await jsonRequest(running.server, `/v1/sessions/${watcher}/subscriptions`)).body
    )
    expect(held.subscriptions).toEqual([])
  })

  it("puts events into a busy subscriber's running turn as they happen", async () => {
    const running = await startServer()
    const watcher = await createChat(running, "Watcher")
    const first = await createChat(running, "First")
    const second = await createChat(running, "Second")
    await subscribe(running, watcher, { targetSessionId: first })
    await subscribe(running, watcher, { targetSessionId: second })
    await holdTurn(running, watcher)

    await finishTurn(running, first)
    await waitFor(() => running.agents.steers.length === 1)
    await finishTurn(running, second)
    await waitFor(() => running.agents.steers.length === 2)

    await waitFor(async () => (await hiddenEvents(running, watcher)).length === 2)
    expect(await hiddenEvents(running, watcher)).toEqual([
      expect.stringContaining(`agentId="${first}" title="First"`),
      expect.stringContaining(`agentId="${second}" title="Second"`)
    ])
    expect(eventPrompts(running)).toEqual([])
  })

  it("holds an event while the subscriber waits on a question and sends it once that is answered", async () => {
    const running = await startServer()
    const watcher = await createChat(running, "Watcher")
    const worker = await createChat(running, "Fix login")
    await subscribe(running, watcher, { targetSessionId: worker })
    await prompt(running, watcher, "ask until cancelled")
    await waitFor(async () => (await transcript(running, watcher)).pendingQuestion !== undefined)
    const watcherAgent = running.agents.prompts[0]![0]
    const emitToWatcher = running.agents.sinks.get(watcherAgent)!

    await finishTurn(running, worker)
    await waitFor(async () => (await queuedTexts(running, watcher)).length === 1)
    const steeredWhileAsking = [...running.agents.steers]
    await emitToWatcher(questionEvent(watcherAgent, askedQuestion, { outcome: "answered" }))
    await waitFor(() => running.agents.steers.length === 1)

    expect(steeredWhileAsking).toEqual([])
    expect(running.agents.steers[0]?.[1]).toContain(`agentId="${worker}" title="Fix login"`)
  })

  it("records delivered events as hidden transcript items, unlike prompts the user typed", async () => {
    const running = await startServer()
    const watcher = await createChat(running, "Watcher")
    const worker = await createChat(running, "Fix login")
    await subscribe(running, watcher, { targetSessionId: worker })
    await finishTurn(running, watcher)

    await finishTurn(running, worker)
    await waitFor(async () =>
      (await transcript(running, watcher)).items.some((item) => item.origin === "event")
    )

    const users = (await transcript(running, watcher)).items.filter((item) => item.role === "user")
    expect(users.map((item) => [item.text.startsWith("<codevisor-event"), item.origin])).toEqual([
      [false, undefined],
      [true, "event"]
    ])
  })

  it("skips archived subscribers", async () => {
    const running = await startServer()
    const archived = await createChat(running, "Archived")
    const live = await createChat(running, "Live")
    const worker = await createChat(running, "Fix login")
    await subscribe(running, archived, { targetSessionId: worker })
    await subscribe(running, live, { targetSessionId: worker })
    await archiveSessionViaWorkspace(running.services, "api-project", archived)

    await finishTurn(running, worker)
    await waitFor(async () => (await hiddenEvents(running, live)).length === 1)

    expect(await hiddenEvents(running, archived)).toEqual([])
  })

  it("tells subscribers when a target starts waiting on a question, even during background work", async () => {
    const running = await startServer()
    const watcher = await createChat(running, "Watcher")
    const worker = await createChat(running, "Fix login")
    await subscribe(running, watcher, { targetSessionId: worker, events: ["waiting_for_user"] })
    await holdTurn(running, worker)
    const workerAgent = newestAgent(running)
    await emitTasks(workerAgent, [shellTask])

    await workerAgent.emit({
      kind: "session.output",
      subjectId: workerAgent.id,
      payload: {
        sessionUpdate: "question",
        questionId: "q1",
        questions: [
          { id: "go", question: "Ship it?", options: [{ label: "Yes" }], allowsOther: false }
        ]
      }
    })
    await waitFor(async () => (await hiddenEvents(running, watcher)).length === 1)

    const [event] = await hiddenEvents(running, watcher)
    expect(event).toContain(
      `<codevisor-event type="session.waiting_for_user" agentId="${worker}" title="Fix login" kind="question"`
    )
    expect(event).toContain('"questionId":"q1"')
    expect(event).toContain("Answer it with agents.answer({ agentId, machine, questionId,")
    await post(running, `/v1/sessions/${worker}/cancel`, {})
  })

  it("delivers a final reply far longer than the report limit in full", async () => {
    const running = await startServer()
    const watcher = await createChat(running, "Watcher")
    const worker = await createChat(running, "Write the report")
    await subscribe(running, watcher, { targetSessionId: worker })
    const report = Array.from({ length: 3_000 }, (_, line) => `Finding ${line}.`).join("\n")

    await prompt(running, worker, report)
    await waitFor(() => eventPrompts(running).length === 1)

    expect(eventPrompts(running)[0]!.input.split("\n").slice(1, -1).join("\n")).toBe(
      `Echo: ${report}`
    )
  })

  it("reports a turn that leaves a dev server running right away, and a later wake-up as its own turn", async () => {
    const running = await startServer()
    const watcher = await createChat(running, "Watcher")
    const worker = await createChat(running, "Run the tests")
    await subscribe(running, watcher, { targetSessionId: worker })
    await holdTurn(running, worker)
    const workerAgent = newestAgent(running)
    await emitTasks(workerAgent, [shellTask])
    await post(running, `/v1/sessions/${worker}/cancel`, {})
    await waitFor(async () => (await hiddenEvents(running, watcher)).length === 1)

    await followUpTurnAfterTasks(workerAgent, "All 312 tests passed.")
    await waitFor(async () => (await hiddenEvents(running, watcher)).length === 2)

    const [first, second] = await hiddenEvents(running, watcher)
    expect(first).toContain('stopReason="cancelled"')
    expect(second).toContain('stopReason="end_turn"')
    expect(second).toContain("\nAll 312 tests passed.\n")
  })

  it("reports a target's error to subscribers that asked for errors", async () => {
    const running = await startServer()
    const watcher = await createChat(running, "Watcher")
    const worker = await createChat(running, "Fix login")
    await subscribe(running, watcher, { targetSessionId: worker, events: ["errored"] })

    await prompt(running, worker, "prompt fails")
    await waitFor(() => eventPrompts(running).length === 1)

    expect(eventPrompts(running)[0]!.input).toContain(
      `<codevisor-event type="session.errored" agentId="${worker}" title="Fix login"`
    )
    expect(eventPrompts(running)[0]!.input).toContain("prompt failed")
  })

  it("doesn't bounce a turn back to the session whose event started it", async () => {
    const running = await startServer()
    const left = await createChat(running, "Left")
    const right = await createChat(running, "Right")
    const observer = await createChat(running, "Observer")
    await subscribe(running, left, { targetSessionId: right })
    await subscribe(running, right, { targetSessionId: left })
    await subscribe(running, observer, { targetSessionId: left })

    await finishTurn(running, right)
    await waitFor(async () => (await hiddenEvents(running, observer)).length === 1)

    expect(await hiddenEvents(running, left)).toEqual([expect.stringContaining('title="Right"')])
    expect(await hiddenEvents(running, observer)).toEqual([expect.stringContaining('title="Left"')])
    expect(await hiddenEvents(running, right)).toEqual([])
  })

  it("lists, refuses, and removes subscriptions", async () => {
    const running = await startServer()
    const watcher = await createChat(running, "Watcher")
    const worker = await createChat(running, "Fix login")

    const self = await post(running, `/v1/sessions/${watcher}/subscriptions`, {
      targetSessionId: watcher
    })
    const missing = await post(running, `/v1/sessions/${watcher}/subscriptions`, {
      targetSessionId: "no-such-session"
    })
    const created = await subscribe(running, watcher, { targetSessionId: worker })
    const listed = decode(SessionSubscriptionList)(
      (await jsonRequest(running.server, `/v1/sessions/${watcher}/subscriptions`)).body
    )
    const removed = await jsonRequest(
      running.server,
      `/v1/sessions/${watcher}/subscriptions/${created.id}`,
      { method: "DELETE" }
    )
    const again = await jsonRequest(
      running.server,
      `/v1/sessions/${watcher}/subscriptions/${created.id}`,
      { method: "DELETE" }
    )

    expect([self.status, missing.status, removed.status, again.status]).toEqual([
      422, 404, 204, 404
    ])
    expect(listed.subscriptions).toEqual([
      expect.objectContaining({
        id: created.id,
        targetSessionId: worker,
        events: ["turn_ended", "waiting_for_user", "errored"],
        once: false
      })
    ])
  })

  it("explains that unknown jobs are gone", async () => {
    const running = await startServer()

    const missing = await jsonRequest(running.server, "/v1/jobs/feedface01")

    expect(missing.status).toBe(404)
    expect(JSON.stringify(missing.body)).toContain("don't survive a server restart")
  })

  it("says nothing about an update pause and reports the turn once it really ends", async () => {
    const paths = restartStatePaths()
    const running = await startServer(paths)
    const watcher = await createChat(running, "Watcher")
    const worker = await createChat(running, "Fix login", { createdByAgentId: watcher })
    await subscribe(running, watcher, { targetSessionId: worker, once: true })
    await holdTurn(running, worker, watcher)

    await pauseForUpdate(running.server)
    expect((await transcript(running, worker)).items.at(-1)).toMatchObject({
      stopKind: "pausedForUpdate"
    })
    expect(await run(running.services.db.listPromptQueue(watcher))).toEqual([])
    await stopServer(running.server)

    const restarted = { ...running, server: await startWithApp(running.services, undefined, paths) }
    await waitFor(() => eventPrompts(restarted).length === 1)

    expect(running.agents.prompts.map(([, input]) => input)).toEqual([
      "prompt until cancelled",
      updateResumeNotice([]),
      expect.stringContaining(`type="session.turn_ended" agentId="${worker}"`)
    ])
    expect(eventPrompts(restarted)[0]!.input).toContain('stopReason="end_turn"')
  })
})
