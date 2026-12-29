import assert from "node:assert/strict"
import { test } from "node:test"

import {
  chat,
  createdAt,
  later,
  messageId as itemId,
  mirrorTranscript,
  sessionId
} from "./delivery-fixture.mjs"
import { destination } from "./delivery-rules.mjs"

test("a cancelled assistant turn needs no text or stop reason on the conversation copy", () => {
  const page = cancelled()
  assert.equal(resolve(page)?.sessionId, sessionId)

  const item = page.detail.items.at(-1)
  delete item.phase
  Object.assign(item, { turnId: "turn-1", startedAt: createdAt, endedAt: later })
  mirrorTranscript(page.detail)
  assert.equal(resolve(page)?.sessionId, sessionId)

  item.interactions = [{ kind: "question", answer: { outcome: "cancelled" } }]
  page.detail.sessionPlan = { entries: [{ status: "completed" }] }
  assert.equal(resolve(page)?.sessionId, sessionId)
})

test("only the last transcript item can prove an empty cancellation", () => {
  const page = cancelled()
  const { items, conversation } = page.detail
  const item = items.at(-1)
  delete item.stopReason
  assert.equal(resolve(page), undefined)
  conversation.at(-1).stopReason = "cancelled"
  assert.equal(resolve(page), undefined)

  item.stopReason = "cancelled"
  assert.equal(resolve(page)?.sessionId, sessionId)
  items.push({ ...item, id: "later", sequence: 3, stopReason: "end_turn" })
  conversation.push({ ...conversation.at(-1), id: "later", stopReason: "end_turn" })
  assert.equal(resolve(page), undefined)
})

test("a completed answer or a cancellation may leave unfinished checklist entries", () => {
  for (const page of [chat(), cancelled()]) {
    page.detail.sessionPlan = { entries: [{ status: "pending" }] }
    assert.equal(resolve(page)?.sessionId, sessionId)
    page.detail.pendingPlanApproval = true
    assert.equal(resolve(page), undefined)
  }
})

test("a tool-only completion needs an end time", () => {
  const page = chat()
  const item = page.detail.items.at(-1)
  delete item.phase
  Object.assign(item, { text: "", stopReason: "end_turn", endedAt: later, hasDetails: true })
  mirrorTranscript(page.detail)
  assert.equal(resolve(page)?.sessionId, sessionId)
  delete item.endedAt
  assert.equal(resolve(page), undefined)
})

test("finished and cancelled turns can settle on their last commentary", () => {
  for (const stopReason of ["end_turn", "cancelled"]) {
    const page = commentary({ stopReason })
    assert.equal(resolve(page)?.sessionId, sessionId)
    assert.equal(resolve(commentary({ stopReason, endedAt: undefined })), undefined)
    page.detail.conversation.at(-1).messageId = "other"
    assert.equal(resolve(page), undefined)
  }
})

test("commentary needs a settled turn and an identifiable nonblank message", () => {
  for (const change of [
    { endedAt: "invalid" },
    { messageId: undefined },
    { messageId: " " },
    { messageId: 4 },
    { text: "" },
    { text: " " },
    { stopReason: undefined },
    { stopReason: "refusal" },
    { stopKind: "interrupted" },
    { retryable: true },
    { isGenerating: true }
  ]) {
    assert.equal(resolve(commentary(change)), undefined, JSON.stringify(change))
  }
})

test("nonempty text cannot mask a refusal, limit or unknown stop reason", () => {
  const page = chat()
  const item = page.detail.items.at(-1)
  item.stopReason = "end_turn"
  assert.equal(resolve(page)?.sessionId, sessionId)
  for (const reason of ["max_tokens", "max_turn_requests", "refusal", "pending", "unknown", null]) {
    item.stopReason = reason
    assert.equal(resolve(page), undefined, String(reason))
  }
})

test("a cancelled turn cannot override unclear authorship, interruption or active work", () => {
  rejectChanges(
    (page) => page.detail.items.at(-1),
    [
      { origin: "event" },
      { origin: "fork" },
      { initiatedBy: "agent" },
      { attribution: { kind: "app", viewId: "view", plugin: "plugin" } },
      { sentByAgentId: "agent" },
      { sentByAgentMachineId: "remote" },
      { stopKind: "pausedForUpdate" },
      { stopKind: "interrupted" },
      { stopDetail: "failure" },
      { retryable: true },
      { phase: "commentary" },
      { compaction: "completed" },
      { textResource: { itemId: "answer", fields: [{ name: "text", sizeBytes: 20 }] } },
      { status: "pending" },
      { turnState: "started" },
      { isGenerating: true },
      { interactions: [{ kind: "question" }] },
      { setupRequests: [{ outcome: "unknown" }] },
      { pluginSetups: [{ state: "pending" }] }
    ]
  )
})

test("an ambiguous or out-of-order transcript cannot establish the last turn", () => {
  const page = cancelled()
  const { items, conversation } = page.detail
  items[1].sequence = items[0].sequence
  assert.equal(resolve(page), undefined)

  items[1].sequence = 2
  items[1].id = items[0].id.toUpperCase()
  conversation[1].id = items[1].id
  assert.equal(resolve(page), undefined)
})

test("the conversation copy cannot contradict the cancelled turn", () => {
  rejectChanges(
    (page) => page.detail.conversation.at(-1),
    [
      { text: "other" },
      { isGenerating: true },
      { sessionId: "elsewhere" },
      { role: "user" },
      { messageId: "other" },
      { createdAt: later },
      { stopReason: "end_turn" },
      { stopKind: "interrupted" },
      { phase: "commentary" },
      { origin: "fork" },
      { sentByAgentId: "agent" },
      { interactions: [{ kind: "question" }] }
    ]
  )
})

test("an empty cancellation still needs an idle session, empty queue and settled page", () => {
  rejectChanges((page) => page.navigation.sessions[0], [{ sidebarState: "inProgress" }])
  rejectChanges((page) => page.detail.session, [{ actionRequired: true }])
  rejectChanges(
    (page) => page.detail,
    [
      { hasNewer: true },
      { hasNewer: undefined },
      { promptQueue: [{ id: "waiting" }] },
      { pendingQuestion: { questionId: "q" } },
      { pendingPlanApproval: true },
      { updateGate: { harnessId: "codex" } },
      { autoResume: {} },
      { backgroundTasks: [{ status: "unknown" }] },
      { setupActivities: [{ kind: "project.setup", state: "started" }] }
    ]
  )
})

function commentary(change) {
  const page = chat()
  const text = "I opened the selected document."
  const field = { name: "text", encoding: "text", sizeBytes: text.length * 2, pageCount: 1 }
  Object.assign(page.detail.items.at(-1), {
    id: itemId,
    turnId: "turn-1",
    startedAt: createdAt,
    endedAt: later,
    stopReason: "cancelled",
    phase: "commentary",
    hasDetails: true,
    messageId: "text:4",
    text,
    textPosition: 1,
    textRevision: 4,
    textGeneration: 0,
    textResource: {
      itemId,
      entryKey: "text:4",
      fields: [{ ...field, revision: 4, generation: 0 }]
    },
    ...change
  })
  mirrorTranscript(page.detail)
  return page
}

function cancelled() {
  const page = chat()
  Object.assign(page.detail.items.at(-1), { text: "", stopReason: "cancelled" })
  page.detail.conversation.at(-1).text = ""
  return page
}

function rejectChanges(read, changes) {
  for (const change of changes) {
    const page = cancelled()
    Object.assign(read(page), change)
    assert.equal(resolve(page), undefined, JSON.stringify(change))
  }
}

function resolve({ expected, navigation, detail }) {
  return destination(expected, navigation, detail)
}
