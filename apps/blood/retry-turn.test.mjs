import assert from "node:assert/strict"
import { test } from "node:test"

import {
  chat,
  createdAt,
  later,
  messageId,
  mirrorTranscript,
  select,
  setSession
} from "./delivery-fixture.mjs"
import { destination } from "./delivery-rules.mjs"
import { retryTurn } from "./retry-turn.mjs"

const promptText = "  Check the change 🦐\nKeep the line breaks.\n"
const attachment = {
  fileId: "7c991fa3-32ba-4594-bdad-f51c385b2a07",
  name: "example.md",
  kind: "file",
  mimeType: "text/markdown",
  sizeBytes: 32
}

function failed() {
  const page = chat()
  setSession(page, {
    sidebarState: "errored",
    hasUnreadError: true,
    latestAttentionSequence: 1,
    lastTurnFailure: "error"
  })
  const { detail } = page
  const [user, assistant] = detail.items
  Object.assign(user, { messageId, text: promptText, updatedAt: createdAt })
  const field = { name: "text", revision: 0, encoding: "text", generation: 0, pageCount: 1 }
  user.textResource = {
    itemId: user.id,
    entryKey: "message::" + messageId,
    fields: [{ ...field, sizeBytes: promptText.length * 2 }]
  }
  delete assistant.phase
  Object.assign(assistant, {
    turnId: "provider-turn",
    startedAt: createdAt,
    endedAt: later,
    text: "",
    stopReason: "end_turn",
    stopKind: "harnessFailed",
    stopDetail: "unexpected status 500 Internal Server Error",
    revision: 2
  })
  detail.nextAfter = "after:2"
  mirrorTranscript(detail)
  return page
}

function retry({ expected, navigation, detail }) {
  return retryTurn(expected, navigation, detail)
}

function rejectChanges(read, changes) {
  for (const change of changes) {
    const page = failed()
    Object.assign(read(page), change)
    if (read === user || read === assistant) mirrorTranscript(page.detail)
    assert.equal(retry(page), undefined, JSON.stringify(change))
  }
}

const detailOf = (page) => page.detail
const userCopy = (page) => page.detail.conversation[0]
const assistantCopy = (page) => page.detail.conversation.at(-1)
const user = (page) => page.detail.items[0]
const assistant = (page) => page.detail.items.at(-1)
const summary = (page) => page.navigation.sessions[0]
const session = (page) => page.detail.session

test("a Codex end_turn failure returns the original prompt and a private destination fingerprint", () => {
  const page = failed()
  const before = structuredClone(page)
  const { destination: target, ...offer } = retry(page)
  assert.deepEqual(offer, {
    assistant: "answer",
    revision: 2,
    cursor: 11,
    kind: "harnessFailed",
    detail: "Internal server error.",
    prompt: { text: promptText, messageId }
  })
  assert.match(target, /^[a-f0-9]{64}$/)
  assert.deepEqual(page, before)
  assert.equal(destination(page.expected, page.navigation, page.detail), undefined)

  for (const sidebarState of ["idle", "unread"]) {
    setSession(page, { sidebarState, hasUnreadError: false })
    assert.equal(retry(page).destination, target)
    assert.equal(destination(page.expected, page.navigation, page.detail), undefined)
  }
})

test("session.error can lack a provider turn, stop reason and retry flag", () => {
  const page = failed()
  const item = assistant(page)
  delete item.turnId
  delete item.stopReason
  item.stopDetail = "Claude Code stopped unexpectedly."
  setSession(page, { harnessId: "claude-code" })
  assert.equal(retry(page).detail, item.stopDetail)

  delete item.stopKind
  assert.equal(retry(page).kind, "harnessFailed")
  item.stopReason = "end_turn"
  item.stopDetail = "The Claude connection ended unexpectedly."
  item.retryable = true
  assert.equal(retry(page).detail, item.stopDetail)
})

test("public errors never forward raw diagnostics or copy private provider fields", () => {
  const page = failed()
  const item = assistant(page)
  item.retryable = true
  item.stopDetail = "provider trace /private/work/session?key=secret " + "x".repeat(4096)
  const first = retry(page)
  assert.equal(first.detail, "The agent stopped with an error.")
  assert.doesNotMatch(
    JSON.stringify(first),
    /trace|secret|provider-turn|private-account|native-thread|gpt-|\/project/
  )
  item.stopDetail = "Other diagnostic"
  assert.notEqual(retry(page).destination, first.destination)
  delete item.stopDetail
  assert.equal(retry(page).detail, first.detail)
  delete item.stopKind
  assert.equal(retry(page), undefined)
})

test("visible attachment references are copied in order, including attachment-only messages", () => {
  const page = failed()
  const row = user(page)
  const image = {
    ...attachment,
    fileId: messageId,
    name: "shot.png",
    mimeType: "image/png",
    kind: "image"
  }
  row.attachments = [{ ...attachment, extra: "internal" }, image]
  mirrorTranscript(page.detail)
  assert.deepEqual(retry(page).prompt, {
    text: promptText,
    messageId,
    attachments: [attachment, image]
  })
  delete row.textResource
  row.text = ""
  mirrorTranscript(page.detail)
  const prompt = retry(page).prompt
  assert.deepEqual(prompt, { text: "", messageId, attachments: [attachment, image] })
  prompt.attachments[1].name = "changed"
  assert.equal(image.name, "shot.png")
  page.detail.conversation[0].attachments = [image]
  assert.equal(retry(page), undefined)
})

test("a repeated failed attempt can only reach its contiguous visible user", () => {
  const page = failed()
  const { detail } = page
  const prior = assistant(page)
  detail.items.push({
    ...prior,
    id: "again",
    turnId: "attempt-2",
    sequence: 3,
    createdAt: later,
    startedAt: later
  })
  detail.nextAfter = "after:3"
  mirrorTranscript(detail)
  assert.equal(retry(page).assistant, "again")
  assert.equal(retry(page).prompt.messageId, messageId)

  prior.turnId = "ATTEMPT-2"
  assert.equal(retry(page), undefined)
  prior.turnId = "provider-turn"
  delete prior.stopDetail
  delete prior.stopKind
  assert.equal(retry(page), undefined)
  detail.items.splice(0, 2)
  detail.hasMore = true
  mirrorTranscript(detail)
  assert.equal(retry(page), undefined)
})

test("the latest user wins and a missing or substituted message cannot fall back to older content", () => {
  const page = failed()
  const { detail } = page
  delete user(page).textResource
  const first = { ...user(page), id: "older", sequence: 0, messageId: "older-id", text: "Prior" }
  detail.items.unshift(first)
  mirrorTranscript(detail)
  assert.equal(retry(page).prompt.text, promptText)
  first.messageId = messageId.toUpperCase()
  mirrorTranscript(detail)
  assert.equal(retry(page), undefined)
  first.messageId = "older-id"
  delete detail.items[1].messageId
  mirrorTranscript(detail)
  assert.equal(retry(page), undefined)
})

test("terminal failure needs compatible flags, timestamps and an explicit generic error", () => {
  const kinds = ["usageLimit", "authRequired", "forbidden", "pausedForUpdate", "interrupted"]
  const reasons = ["cancelled", "refusal", "max_turn_requests", "max_tokens", "pending", null]
  rejectChanges(assistant, [
    ...[...kinds, "other", null].map((stopKind) => ({ stopKind, retryable: true })),
    ...reasons.map((stopReason) => ({ stopReason })),
    { retryable: false },
    { retryable: "true" },
    ...[undefined, " ", null].map((stopDetail) => ({ stopDetail })),
    ...[undefined, "invalid"].map((endedAt) => ({ endedAt })),
    { startedAt: "2026-04-13T17:12:00Z" },
    { turnId: " " },
    { messageId: 42 },
    { attachments: [{ ...attachment, hidden: true }] },
    { stopKind: undefined, stopDetail: "Cancelled" },
    ...[0, 1.5].map((revision) => ({ revision })),
    ...[1, 3].map((sequence) => ({ sequence })),
    ...["commentary", "analysis"].map((phase) => ({ phase })),
    { text: "<codevisor-event>hidden" },
    { text: "[hidden](file:///private)" },
    { state: "active" },
    { turnState: "started" },
    { stopDetail: "<codevisor-event>hidden" },
    { stopDetail: "Sign in to continue." },
    { stopDetail: "You've hit your usage limit." },
    { stopDetail: "Claude declined to respond." },
    { stopDetail: "Reached the usage budget." },
    { stopDetail: "This organization isn't allowed to use this model." },
    { stopDetail: "[retry](file:///private)" },
    { stopDetail: "error\u202e" }
  ])
})

test("failure projection cannot erase disagreement with the public conversation", () => {
  rejectChanges(assistantCopy, [
    { stopKind: "usageLimit" },
    { stopReason: "cancelled" },
    { stopDetail: "other" },
    { retryable: false },
    { isGenerating: true },
    { role: "user" },
    { sessionId: "other" },
    { revision: 1 },
    { text: "other" },
    { hidden: true }
  ])
  rejectChanges(userCopy, [
    { messageId: undefined },
    { messageId: "other" },
    { text: "other" },
    { createdAt: later },
    { role: "assistant" },
    { private: true }
  ])
  const page = failed()
  Object.assign(page.detail.conversation[1], assistant(page))
  assert.equal(retry(page).assistant, "answer")
  page.detail.items[0] = Object.create(user(page))
  assert.equal(retry(page), undefined)
})

test("a partial, shadowed, superseded or out-of-order transcript cannot authorize retry", () => {
  assert.equal(retryTurn(), undefined)
  rejectChanges(
    (page) => page.navigation,
    [{ eventCursor: -1 }, { deleted: [] }, { partial: true }]
  )
  rejectChanges(detailOf, [
    { eventCursor: undefined },
    { eventCursor: 1.1 },
    { eventCursor: 0 },
    { hasNewer: true },
    { hasNewer: undefined },
    { nextAfter: "after:3" },
    { items: [] },
    { items: null },
    { conversation: undefined },
    { conversation: [null, null] },
    { truncated: true }
  ])
  for (const role of ["user", "assistant", "system"]) {
    const page = failed()
    page.detail.items.push({ ...user(page), role, id: "newer", sequence: 3, messageId: "later" })
    page.detail.nextAfter = "after:3"
    mirrorTranscript(page.detail)
    assert.equal(retry(page), undefined)
  }
})

test("both rows must be public human content with no plan, question, approval or setup", () => {
  for (const read of [user, assistant]) {
    rejectChanges(read, [
      { sessionId: "other" },
      ...["event", "fork", "system"].map((origin) => ({ origin })),
      { attribution: { kind: "app" } },
      { initiatedBy: "agent" },
      { sentByAgentId: "peer" },
      { sentByAgentMachineId: "remote" },
      { compaction: "failed" },
      ...["isGenerating", "isBot", "hidden", "partial", "truncated", "isClipped"].map((flag) => ({
        [flag]: true
      })),
      { _meta: { private: true } },
      { audience: ["assistant"] },
      { channel: "analysis" },
      { source: "system" },
      { content: "different" },
      { pendingApproval: {} },
      { markdown: "other" },
      { offset: 1 },
      { totalLength: 900 },
      { interactions: [{ kind: "question", answer: { outcome: "answered" } }] },
      { setupRequests: [{ outcome: "cancelled" }] },
      { pluginSetups: [{ state: "connected" }] },
      { planProposedAt: createdAt },
      { planResource: {} },
      { planDocument: "review" },
      { pendingPlanApproval: true },
      { actionRequiredKind: "approval" }
    ])
  }
})

test("only exact complete inline user content can be resubmitted", () => {
  const resource = user(failed()).textResource
  rejectChanges(user, [
    { messageId: "bad/id", textResource: undefined },
    { textResource: { ...resource, entryKey: "imported-text" } },
    { textResource: { ...resource, itemId: "other" } },
    { textResource: { ...resource, fields: [{ ...resource.fields[0], sizeBytes: 999 }] } },
    { textRevision: 4 },
    { textResource: { ...resource, fields: [{ ...resource.fields[0], pageCount: 0 }] } },
    { hasDetails: true },
    { stopReason: "end_turn" }
  ])
  for (const text of [
    "",
    "   ",
    "\u200b",
    "/compact",
    "Forked from session",
    "<system>hidden</system>",
    "<codevi\u200bsor-event>hidden",
    "<codevisor-event>event",
    "&lt;codevisor-tag",
    "<codevisor-quote>secret",
    "[label](file:///private)",
    "hidden\u202e",
    "a\u0000b",
    "\ud800",
    "x".repeat(24001)
  ]) {
    rejectChanges(user, [{ text, textResource: undefined }])
  }
})

test("a visible final answer and complete work can accompany a terminal failure", () => {
  const page = failed()
  const { detail } = page
  detail.hasMore = true
  detail.nextBefore = "1"
  detail.backgroundTasks = [{ status: "completed" }]
  detail.setupActivities = [{ kind: "worktree.setup", state: "completed" }]
  Object.assign(assistant(page), { phase: "final", text: "I started the work.", hasDetails: true })
  mirrorTranscript(detail)
  assert.deepEqual(retry(page).prompt, { text: promptText, messageId })
})

test("invalid or hidden attachment sets block the whole prompt", () => {
  for (const attachments of [
    null,
    [null],
    [attachment, attachment],
    [{ ...attachment, name: "../file" }],
    [{ ...attachment, name: "\u200b" }],
    [{ ...attachment, private: true }],
    [{ ...attachment, redacted: true }],
    [{ ...attachment, fileId: "missing" }],
    [{ ...attachment, name: "<codevisor-event>" }]
  ])
    rejectChanges(user, [{ attachments }])
})

test("failure state must agree and no queue, gate, pending decision or work may remain", () => {
  for (const read of [summary, session]) {
    rejectChanges(read, [
      { lastTurnFailure: undefined },
      { lastTurnFailure: "usageLimit" },
      { sidebarState: "idle" },
      { hasUnreadError: false },
      { latestAttentionSequence: 2 },
      { workingStartedAt: createdAt },
      { talkingToAgent: true },
      { unavailableConfigSelections: { model: "removed" } }
    ])
  }
  for (const read of [summary, session, detailOf]) {
    rejectChanges(read, [
      { actionRequired: true },
      { pendingApproval: {} },
      { turnActive: true },
      { runtimeState: "running" },
      { actionRequiredKind: "approval" },
      { pendingPlanApproval: true },
      { pendingQuestion: {} },
      { autoResume: {} },
      { updateGate: {} },
      { blocked: true }
    ])
  }
  rejectChanges(detailOf, [
    { workingStartedAt: createdAt },
    { promptQueue: undefined },
    { promptQueue: [{ id: "next" }] },
    { goal: { status: "active" } },
    { setupActivities: [{ kind: "worktree.setup", state: "started" }] },
    { backgroundTasks: [{ status: "running" }] },
    { sessionPlan: { entries: [{ status: "pending" }] } }
  ])
})

test("delivery authorization still requires unique local ownership and an established configured agent", () => {
  rejectChanges(
    (page) => page.expected,
    [{ root: "/different" }, { pane: "other" }, { workspaceCreated: later }]
  )
  rejectChanges((page) => page.navigation.projects[0], [{ origin: "imported" }, { isBot: true }])
  rejectChanges((page) => page.navigation.checkouts[0], [{ retiredAt: later }])
  rejectChanges((page) => page.navigation.workspaces[0], [{ isArchived: true }, { isRunner: true }])
  rejectChanges((page) => page.navigation.panes[0], [{ resourceId: "other" }])
  for (const read of [summary, session]) {
    rejectChanges(read, [
      { agentSessionId: "" },
      { harnessId: "another" },
      { harnessAccountId: "other" },
      { configSelections: {} },
      { cwd: "/other" },
      { createdBy: "agent" },
      { createdByAgentId: "other" },
      { isDetached: true },
      { latestBotMessage: {} },
      { worktreeId: "another" },
      { isSandbox: true },
      { labels: { "codevisor-restored-agent-session": "agent" } }
    ])
  }
  const page = failed()
  page.navigation.sessions.push({ ...summary(page), id: "other", agentSessionId: "NATIVE-THREAD" })
  assert.equal(retry(page), undefined)
  page.navigation.sessions.pop()
  page.detail.stateUpdates[0].configOptions[0].options[0].disabled = true
  assert.equal(retry(page), undefined)
})

test("retry is bound to the owner, checkout, configuration and original turn", () => {
  const key = retry(failed()).destination
  for (const change of [
    (page) => setSession(page, { agentSessionId: "another" }),
    (page) => setSession(page, { harnessAccountId: "another" }),
    (page) => setSession(page, { harnessId: "claude-code" }),
    (page) => select(page, "effort", "medium"),
    (page) => Object.assign(page.detail.stateUpdates[1], { currentModeId: "another" }),
    (page) => Object.assign(page.navigation.projects[0].locations[0], { id: "another" }),
    (page) => Object.assign(page.navigation.panes[0], { createdAt: later }),
    (page) => Object.assign(assistant(page), { turnId: "another" }),
    (page) => {
      page.expected.checkoutCreated = later
      page.navigation.checkouts[0].createdAt = later
    }
  ]) {
    const page = failed()
    change(page)
    assert.notEqual(retry(page).destination, key)
  }
})
