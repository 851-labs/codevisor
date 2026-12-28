import { TranscriptPage } from "@codevisor/api"
import { Schema } from "effect"
import { expect, it, onTestFinished } from "vitest"

import { finishTurn, sessionClient, uploadEvents } from "./chat-command-test-support.js"
import { connectApp, connectMachine, devLogin } from "./cloud-test-support.js"

const openChat = async () => {
  const token = await devLogin()
  const machine = await connectMachine(token, "attention")
  onTestFinished(() => machine.socket.close())
  const client = sessionClient(machine)
  await client.call("open", { session: client.session, project: client.project })
  return { ...client, machine, token }
}

it("marks a new chat unread without creating a turn and clears it on read at sequence zero", async () => {
  const { id, call, session } = await openChat()
  const unread = {
    id,
    unreadCount: 1,
    latestAttentionSequence: 0,
    lastSeenAttentionSequence: 0,
    sidebarState: "unread"
  }
  expect(await call("unread", {})).toMatchObject(unread)
  await call("unread", {})
  expect(await call("open", { session })).toMatchObject({
    session: unread,
    transcript: { items: [], eventCursor: 1 }
  })

  const read = { ...unread, unreadCount: 0, sidebarState: "idle" }
  expect(await call("read", { throughSequence: 0 })).toMatchObject(read)
  expect(await call("detail")).toMatchObject({ session: read, eventCursor: 2 })
  expect(await call("events?since=0")).toMatchObject({
    revision: 2,
    events: [
      { id: 1, kind: "session.attention.updated", payload: unread },
      { id: 2, kind: "session.attention.updated", payload: read }
    ]
  })
})

it("keeps the read cursor across manual marks and later runner uploads", async () => {
  const { machine, id, call } = await openChat()
  expect((await finishTurn(machine, id)).status).toBe(200)
  await call("read", { throughSequence: 99 })
  expect(await call("unread", {})).toMatchObject({
    lastSeenAttentionSequence: 1,
    latestAttentionSequence: 1,
    unreadCount: 1
  })

  const upload = await uploadEvents(machine, id, "next", [
    { seq: 1, kind: "session.updated", payload: { turnState: "started", turnId: "two" } }
  ])
  expect(upload.status).toBe(200)
  expect(await call("detail")).toMatchObject({
    session: { unreadCount: 1, sidebarState: "inProgress" }
  })
  expect(await call("read", { throughSequence: 0 })).toMatchObject({
    lastSeenAttentionSequence: 1,
    unreadCount: 0,
    sidebarState: "inProgress"
  })
})

it("only acknowledges an error when the read cursor reaches its turn", async () => {
  const { machine, id, call } = await openChat()
  const upload = await uploadEvents(machine, id, "failed", [
    { seq: 1, kind: "session.updated", payload: { turnState: "started" } },
    { seq: 2, kind: "session.error", payload: { message: "Failed" } }
  ])
  expect(upload.status).toBe(200)
  expect(await call("read", { throughSequence: 0 })).toMatchObject({
    hasUnreadError: true,
    sidebarState: "errored"
  })
  expect(await call("read", { throughSequence: 1 })).toMatchObject({
    hasUnreadError: false,
    sidebarState: "idle",
    lastTurnFailure: "error"
  })
})

const proposedPlan = async () => {
  const client = await openChat()
  const { machine, id } = client
  const upload = await uploadEvents(machine, id, "planning", [
    { seq: 1, kind: "session.updated", payload: { modeId: "plan" } },
    { seq: 2, kind: "session.updated", payload: { turnState: "started", turnId: "plan" } },
    {
      seq: 3,
      kind: "session.output",
      payload: { sessionUpdate: "plan_document", markdown: "# Plan" }
    },
    {
      seq: 4,
      kind: "session.updated",
      payload: { turnId: "plan", turnState: "ended", stopReason: "end_turn" }
    }
  ])
  expect(upload.status).toBe(200)
  return client
}

it("clears plan approval without losing the plan or the manual unread mark and replays the change", async () => {
  const { token, id, call } = await proposedPlan()
  expect(await call("unread", {})).toMatchObject({
    actionRequired: true,
    actionRequiredKind: "planApproval",
    pendingPlanApproval: true,
    sidebarState: "waitingForUser"
  })
  const before = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  expect(before.pendingPlanApproval).toBe(true)
  expect(before.items).toHaveLength(1)

  const app = await connectApp(token)
  onTestFinished(() => app.socket.close())
  const revision = before.eventCursor + 1
  const cleared = {
    id,
    actionRequired: false,
    pendingPlanApproval: false,
    unreadCount: 1,
    sidebarState: "unread"
  }
  await call("clear-plan-approval", {})
  expect(await app.reader.nextFrame("chat-changed")).toMatchObject({ chatId: id, revision })
  await call("clear-plan-approval", {})
  expect(await call("events?since=" + String(before.eventCursor))).toMatchObject({
    revision,
    events: [{ id: revision, subjectId: id, kind: "session.attention.updated", payload: cleared }]
  })
  expect(await call("detail")).toMatchObject({ session: cleared, pendingPlanApproval: false })
  expect(await call("transcript")).toMatchObject({
    eventCursor: revision,
    items: before.items,
    pendingPlanApproval: false
  })
})

it("keeps an outstanding question actionable when clearing a plan", async () => {
  const { machine, id, call } = await proposedPlan()
  const question = {
    sessionUpdate: "question",
    questionId: "next",
    questions: [{ id: "where", question: "Where?", options: [], allowsOther: true }]
  }
  const upload = await uploadEvents(machine, id, "question", [
    { seq: 1, kind: "session.output", payload: question }
  ])
  expect(upload.status).toBe(200)
  expect(await call("detail")).toMatchObject({
    pendingPlanApproval: true,
    pendingQuestion: question
  })

  await call("clear-plan-approval", {})
  expect(await call("detail")).toMatchObject({
    pendingPlanApproval: false,
    pendingQuestion: question,
    session: {
      sidebarState: "waitingForUser",
      actionRequired: true,
      actionRequiredKind: "question"
    }
  })
})
