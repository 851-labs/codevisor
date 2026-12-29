import { cloudChat, sandboxConsent } from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { expect, it } from "vitest"
import { z } from "zod"

import {
  finishTurn,
  nextCommand,
  sessionClient,
  uploadEvents
} from "./chat-command-test-support.js"
import { testDb } from "./database-test-support.js"
import { agent, setupRunnerAgents, start } from "./runner-agent-test-support.js"

const route = "child-events"
const list = { action: "subscriptions" }
const subscription = z.object({ subscriptionId: z.uuid() })
const question = {
  sessionUpdate: "question",
  questionId: "which",
  questions: [{ id: "branch", question: "Which branch?", options: [], allowsOther: true }]
}
const failed = { kind: "session.error", payload: { message: "Build failed" } }

const withChild = async (checkout = "shared") => {
  const setup = await setupRunnerAgents()
  const { parent, machine, signIn } = setup
  await signIn()
  const { agentId } = agent.parse(await parent.call("agents", { ...start, checkout }))
  expect((await nextCommand(machine)).chatId).toBe(agentId)
  const child = sessionClient(machine, agentId)
  const subscribe = { action: "subscribe", agentId: agentId.toLowerCase() }
  return { ...setup, child, subscribe }
}

it("returns provider results and wakes the parent with the full reply only for new turns", async () => {
  const { parent, child, machine, subscribe } = await withChild()
  expect((await finishTurn(machine, child.id)).ok).toBe(true)

  const created = await parent.call(route, subscribe)
  const { subscriptionId } = subscription.parse(created)
  expect(created).toEqual({
    subscriptionId,
    agentId: child.id,
    events: ["turn_ended", "waiting_for_user", "errored"],
    once: false,
    createdAt: expect.any(String)
  })
  expect(await parent.call(route, list)).toEqual({ items: [created] })

  const report = "Finding. ".repeat(3000) + "End of report"
  const turn = [
    { seq: 1, kind: "session.updated", payload: { turnState: "started", turnId: "second" } },
    { seq: 2, kind: "session.output", payload: { role: "assistant", text: report } },
    {
      seq: 3,
      kind: "session.updated",
      payload: { turnState: "ended", turnId: "second", stopReason: "end_turn" }
    }
  ]
  expect((await uploadEvents(machine, child.id, "report", turn)).ok).toBe(true)
  const { chatId, command } = await nextCommand(machine)
  expect(chatId).toBe(parent.id)
  const { text } = z.object({ type: z.literal("prompt"), text: z.string() }).parse(command)
  expect(text).toContain(`type="session.turn_ended" agentId="${child.id}"`)
  expect(text).toContain(`subscriptionId="${subscriptionId}"`)
  expect(text).toContain("\n" + report + "\n</codevisor-event>")
  expect(await parent.call("transcript")).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ role: "user", origin: "event" })])
  })

  const replay = [...turn, { seq: 4, kind: "session.updated", payload: { modeId: "code" } }]
  expect((await uploadEvents(machine, child.id, "report", replay)).ok).toBe(true)
  expect(await parent.call("queue")).toEqual([])

  const remove = { action: "unsubscribe", subscriptionId }
  expect(await parent.call(route, remove)).toEqual({ subscriptionId, removed: true })
  expect((await parent.request(route, remove)).status).toBe(404)
  expect((await uploadEvents(machine, child.id, "failed", [{ seq: 1, ...failed }])).ok).toBe(true)
  expect(await parent.call("queue")).toEqual([])
})

it("distinguishes job completions and direct user prompts from parent messages", async () => {
  const { parent, child, machine, subscribe } = await withChild()
  const held = await parent.call(route, { ...subscribe, events: ["user_message", "job_finished"] })
  const { subscriptionId } = subscription.parse(held)
  await parent.call("agents", { action: "message", agentId: child.id, prompt: "Follow up" })
  expect((await finishTurn(machine, child.id)).ok).toBe(true)
  expect((await nextCommand(machine)).chatId).toBe(child.id)
  expect(await parent.call("transcript")).toMatchObject({ items: [] })

  const text = [
    `<codevisor-event type="execution.job_finished" jobId="build" agentId="${child.id}" state="completed" description="Build">`,
    "Result: passed",
    "</codevisor-event>"
  ].join("\n")
  await child.call("prompt?event=1", { text, messageId: "job-build" })
  const end = [{ seq: 1, kind: "session.updated", payload: { turnState: "ended" } }]
  expect((await uploadEvents(machine, child.id, "follow-up", end)).ok).toBe(true)
  expect((await nextCommand(machine)).chatId).toBe(child.id)
  expect(await nextCommand(machine)).toMatchObject({
    chatId: parent.id,
    command: {
      text: expect.stringContaining(`subscriptionId="${subscriptionId}">\nResult: passed`)
    }
  })

  await child.call("prompt", { text: "Show me the diff" })
  expect((await uploadEvents(machine, child.id, "build", end)).ok).toBe(true)
  expect(await parent.call("queue")).toMatchObject([
    { origin: "system", text: expect.stringContaining("Show me the diff") }
  ])
})

it("queues matching events in order and removes a one-shot only on its first match", async () => {
  const { parent, child, subscribe, machine } = await withChild()
  await parent.call("prompt", { text: "Stay busy" })
  expect((await nextCommand(machine)).chatId).toBe(parent.id)

  const waiting = await parent.call(route, {
    ...subscribe,
    events: ["waiting_for_user", "errored"],
    once: true
  })
  const errors = await parent.call(route, { ...subscribe, events: ["errored", "errored"] })
  expect(errors).toMatchObject({ events: ["errored"], once: false })

  const result = await uploadEvents(machine, child.id, "questions", [
    { seq: 1, kind: "session.updated", payload: { turnState: "started" } },
    { seq: 2, kind: "session.output", payload: question },
    { seq: 3, ...failed }
  ])
  expect(result.ok).toBe(true)
  expect(await parent.call(route, list)).toEqual({ items: [errors] })
  const queued = z
    .array(z.object({ origin: z.literal("system"), text: z.string() }))
    .parse(await parent.call("queue"))
  expect(queued).toHaveLength(2)
  expect(queued[0]?.text).toContain('type="session.waiting_for_user"')
  expect(queued[0]?.text).toContain(
    `subscriptionId="${subscription.parse(waiting).subscriptionId}"`
  )
  expect(queued[0]?.text).toContain('"question":"Which branch?"')
  expect(queued[1]?.text).toContain('type="session.errored"')
  expect(queued[1]?.text).toContain(`subscriptionId="${subscription.parse(errors).subscriptionId}"`)
  expect(queued[1]?.text).toContain("Build failed")

  expect((await finishTurn(machine, parent.id)).ok).toBe(true)
  expect(await nextCommand(machine)).toMatchObject({
    chatId: parent.id,
    command: { type: "prompt", text: queued[0]?.text }
  })
})

it("keeps a shared helper under its direct worktree owner and refuses unsafe detach", async () => {
  const { parent, child, machine, signIn } = await withChild("worktree")
  await signIn({ harnessId: "codex", account: "shared-helper-account" })
  const { agentId } = agent.parse(await child.call("agents", { ...start, harness: "codex" }))
  const helper = sessionClient(machine, agentId)
  const subscribe = { action: "subscribe", agentId }
  const detach = { action: "detach", agentId }
  const held = await child.call(route, subscribe)
  const remove = { action: "unsubscribe", ...subscription.parse(held) }

  for (const input of [subscribe, detach, remove, { ...subscribe, agentId: parent.id }]) {
    expect((await parent.request(route, input)).status).toBe(404)
  }
  expect(await parent.call(route, list)).toEqual({ items: [] })
  expect(await child.call(route, list)).toEqual({ items: [held] })

  const denied = await child.request(route, detach)
  expect(denied.status).toBe(409)
  expect(await denied.json()).toMatchObject({ error: expect.stringContaining("parent workspace") })
  expect(await helper.call("agent-access", {})).toMatchObject({
    worktreeOwnerId: child.id,
    accountId: "shared-helper-account",
    harnessId: "codex",
    cwd: parent.project.folderPath + "-worktrees/" + child.id
  })

  await helper.call("archive", { callerAgentId: child.id })
  expect((await child.request(route, subscribe)).status).toBe(409)
  expect(await child.call(route, list)).toEqual({ items: [] })
})

it("checks consent and current workspace membership again before dispatch", async () => {
  const { assignment, child, parent, machine, subscribe } = await withChild()
  for (const extra of [
    { events: ["unknown"] },
    { once: "false" },
    { subscriberSessionId: child.id }
  ]) {
    expect((await parent.request(route, { ...subscribe, ...extra })).status).toBe(400)
  }
  await parent.call(route, subscribe)
  await testDb().update(cloudChat).set({ workspaceId: null }).where(eq(cloudChat.chatId, child.id))
  expect((await finishTurn(machine, child.id)).ok).toBe(true)
  expect(await parent.call("transcript")).toMatchObject({ items: [] })
  expect(await parent.call(route, list)).toEqual({ items: [] })

  await testDb()
    .update(cloudChat)
    .set({ workspaceId: assignment.record.workspaceId })
    .where(eq(cloudChat.chatId, child.id))
  await testDb().delete(sandboxConsent).where(eq(sandboxConsent.userId, assignment.userId))
  expect((await parent.request(route, list)).status).toBe(409)
  expect((await uploadEvents(machine, child.id, "failed", [{ seq: 1, ...failed }])).ok).toBe(true)
  expect(await parent.call("transcript")).toMatchObject({ items: [] })
})
