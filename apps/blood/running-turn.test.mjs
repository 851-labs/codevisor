import assert from "node:assert/strict"
import { test } from "node:test"

import {
  chat,
  createdAt,
  later,
  messageId,
  mirrorTranscript,
  option,
  select,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { runningTurn } from "./running-turn.mjs"

test("a waiting bubble becomes identifiable only when the provider adopts it", () => {
  const page = running()
  delete assistant(page).turnId
  assert.equal(resolve(page), undefined)

  assistant(page).turnId = "provider-turn"
  const before = structuredClone(page)
  const key = resolve(page)
  assert.equal(typeof key, "string")
  assert.ok(key.length > 0)
  assert.doesNotMatch(key, /private|native-thread|provider-turn|gpt-|\/project/)
  assert.deepEqual(page, before)
})

test("streaming text, tool activity, presentation and pagination preserve the same turn", () => {
  const page = running()
  const key = resolve(page)
  assert.ok(key)
  const { navigation, detail } = page
  const item = assistant(page)
  navigation.eventCursor++
  navigation.panes[0].revision++
  navigation.panes[0].title = "Renamed"
  detail.session.updatedAt = later
  detail.session.usage = { outputTokens: 42 }
  detail.sessionPlan = { entries: [{ status: "in_progress" }] }
  detail.stateUpdates[0].configOptions.reverse()
  Object.assign(item, { updatedAt: later, hasDetails: true, revision: 2 })
  assert.equal(resolve(page), key)

  const chunks = [
    ["text:0", "First"],
    ["msg-final", "First reply"]
  ]
  for (const [id, text] of chunks) {
    detail.eventCursor++
    item.revision++
    Object.assign(item, { text, messageId: id, phase: "final", textRevision: detail.eventCursor })
    item.textResource = {
      itemId: item.id,
      entryKey: id === "text:0" ? id : "message::" + id,
      fields: [{ name: "text", encoding: "text", sizeBytes: text.length * 2 }]
    }
    mirrorTranscript(detail)
    assert.equal(resolve(page), key)
  }

  detail.items.shift()
  detail.hasMore = true
  detail.nextBefore = String(item.sequence)
  mirrorTranscript(detail)
  assert.equal(resolve(page), key)
})

test("a plan changes the working clock while the original assistant start stays bound", () => {
  const page = running()
  const key = resolve(page)
  assert.ok(key)
  const item = assistant(page)
  Object.assign(item, { planProposedAt: later, updatedAt: later, planDocument: "Review this plan" })
  assert.equal(resolve(page), undefined)
  setSession(page, { workingStartedAt: later })
  assert.equal(resolve(page), key)

  item.planResumedAt = "2026-04-13T17:12:00.000Z"
  item.updatedAt = item.planResumedAt
  page.detail.session.workingStartedAt = item.planResumedAt
  assert.equal(resolve(page), undefined)
  page.navigation.sessions[0].workingStartedAt = item.planResumedAt
  assert.equal(resolve(page), key)

  item.startedAt = "2026-04-13T17:10:01.000Z"
  assertChanged(page, key)
  delete item.startedAt
  assert.equal(resolve(page), undefined)
})

test("matching session clocks still require valid times in chronological order", () => {
  for (const start of ["", "2026-04-31T17:10:00Z", "2026-04-13T17:09:00Z"]) {
    const page = running()
    assistant(page).startedAt = start
    setSession(page, { workingStartedAt: start })
    assert.equal(resolve(page), undefined, start)
  }
  const page = running()
  Object.assign(assistant(page), { planProposedAt: later, planResumedAt: createdAt })
  assert.equal(resolve(page), undefined)
})

test("a steer moves the provider turn to a new assistant section", () => {
  const page = running()
  const key = resolve(page)
  const { detail } = page
  const [prompt, first] = detail.items
  const next = continuation(first, 4)
  detail.items.push({ ...prompt, sequence: 3, id: "steer", messageId: "second-prompt" }, next)
  mirrorTranscript(detail)
  assert.equal(resolve(page), undefined)

  setSession(page, { workingStartedAt: later })
  assertChanged(page, key)
  const continued = resolve(page)
  first.text = "Late result from the earlier tool call"
  mirrorTranscript(detail)
  assert.equal(resolve(page), continued)
})

test("resuming after a resolved question can leave adjacent assistant sections", () => {
  const page = running()
  const { detail } = page
  const first = assistant(page)
  const next = continuation(first, 3)
  const question = { kind: "question", id: "choice", answer: { outcome: "answered" } }
  first.interactions = [question]
  detail.items.push(next)
  mirrorTranscript(detail)
  setSession(page, { workingStartedAt: later })
  assert.ok(resolve(page))
  delete question.answer
  assert.equal(resolve(page), undefined)
})

test("replacing the destination, runtime or assistant changes the fingerprint", () => {
  const key = resolve(running())
  for (const change of [
    replaceSession,
    (page) => Object.assign(page.navigation.projects[0], { createdAt: later }),
    (page) => Object.assign(page.navigation.panes[0], { createdAt: later }),
    (page) => Object.assign(page.navigation.projects[0].locations[0], { id: "replacement" }),
    (page) => setSession(page, { agentSessionId: "another-thread" }),
    (page) => setSession(page, { harnessId: "claude-code" }),
    (page) => setSession(page, { harnessAccountId: "another-account" }),
    (page) => select(page, "model", "gpt-5.3-codex"),
    (page) => select(page, "effort", "medium"),
    (page) => Object.assign(page.detail.stateUpdates[1], { currentModeId: "plan" }),
    (page) => Object.assign(assistant(page), { turnId: "next-turn" }),
    (page) => Object.assign(assistant(page), { sequence: 3 }),
    (page) => Object.assign(assistant(page), { id: "replacement" })
  ]) {
    const page = running()
    change(page)
    mirrorTranscript(page.detail)
    assertChanged(page, key)
  }
})

test("a side chat binds its own worktree and default model without a pinned account", () => {
  const page = running()
  const { expected, navigation, detail } = page
  Object.assign(expected, { checkout: "branch", root: "/worktrees/topic" })
  navigation.workspaces[0].mainSessionId = "main"
  navigation.sessions.push({ ...navigation.sessions[0], id: "main", agentSessionId: "main-thread" })
  navigation.panes[0].checkoutId = expected.checkout
  navigation.checkouts.push({
    ...navigation.checkouts[0],
    id: expected.checkout,
    path: expected.root,
    worktreeName: "topic",
    worktreeId: "tree"
  })
  setSession(page, {
    harnessId: "pi",
    harnessAccountId: undefined,
    configSelections: undefined,
    cwd: expected.root,
    checkoutId: expected.checkout,
    worktreeName: "topic"
  })
  const model = option("engine", "model", "vendor/first", "vendor/second")
  model.options = [{ group: "vendor", name: "Vendor", options: model.options }]
  detail.stateUpdates = [{ sessionUpdate: "config_option_update", configOptions: [model] }]
  const key = resolve(page)
  model.currentValue = "vendor/second"
  assertChanged(page, key)

  const changed = resolve(page)
  navigation.checkouts[1].worktreeId = "different-tree"
  assertChanged(page, changed)
})

test("an ambiguous local owner or agent cannot establish the running session", () => {
  for (const table of ["projects", "checkouts", "workspaces", "panes", "sessions"]) {
    const page = running()
    const rows = page.navigation[table]
    rows.push({ ...rows[0], id: rows[0].id.toUpperCase() })
    assert.equal(resolve(page), undefined, table)
  }
  const page = running()
  const { sessions } = page.navigation
  const other = { ...sessions[0], id: "another-session", serverId: "remote" }
  sessions.push(other)
  assert.ok(resolve(page))
  other.serverId = "local"
  assert.equal(resolve(page), undefined)
  other.agentSessionId = other.agentSessionId.toUpperCase()
  assert.equal(resolve(page), undefined)
  delete other.serverId
  assert.equal(resolve(page), undefined)
})

test("membership and both session copies must describe ordinary local human work", () => {
  rejectAt((page) => page.expected, [{ createdAt: later }, { serverId: "remote" }])
  rejectAt((page) => page.navigation.projects[0], [{ isBot: true }, { origin: "imported" }])
  rejectAt((page) => page.navigation.projects[0].locations[0], [{ disabled: true }])
  rejectAt(
    (page) => page.navigation.workspaces[0],
    [{ isArchived: true }, { labels: { "codevisor-sandbox": "box" } }, { isRunner: true }]
  )
  rejectAt((page) => page.navigation.checkouts[0], [{ retiredAt: later }])
  rejectAt((page) => page.navigation.panes[0], [{ resourceId: "another" }])
  for (const read of [summary, session]) {
    rejectAt(read, [
      { sidebarState: "idle" },
      { sidebarState: "waitingForUser" },
      { workingStartedAt: undefined },
      { workingStartedAt: later },
      { serverId: "remote" },
      { cwd: "/elsewhere" },
      { checkoutId: "elsewhere" },
      { origin: "imported" },
      { createdBy: "agent" },
      { createdByAgentMachineId: "parent" },
      { forkedFromAgentId: "agent" },
      { latestBotMessage: {} },
      { isDetached: true },
      { isArchived: true },
      { talkingToAgent: true },
      { labels: { "codevisor-restored-agent-session": "agent" } },
      { hasUnreadError: true },
      { lastTurnFailure: "usageLimit" },
      { unavailableConfigSelections: { model: "retired" } }
    ])
  }
})

test("the connected agent and its latest configured model must be verifiable", () => {
  for (const change of [
    { agentSessionId: "" },
    { agentSessionId: undefined },
    { agentSessionId: "bad/id" },
    { harnessAccountId: "" },
    { harnessId: "custom:command" },
    { harnessId: "unknown" },
    { configSelections: { model: "gpt-5.3-codex" } }
  ]) {
    const page = running()
    setSession(page, change)
    assert.equal(resolve(page), undefined, JSON.stringify(change))
  }
  rejectAt(summary, [
    { agentSessionId: "" },
    { agentSessionId: "another-thread" },
    { harnessId: "pi" },
    { harnessAccountId: undefined },
    { configSelections: {} }
  ])
  rejectAt((page) => page.detail.stateUpdates[0], [{ sessionId: "other" }, { disabled: true }])
  const page = running()
  const [model] = page.detail.stateUpdates[0].configOptions
  model.options[0].disabled = true
  assert.equal(resolve(page), undefined)
  delete model.options[0].disabled
  page.detail.stateUpdates.push({ sessionUpdate: "config_option_update", configOptions: [] })
  assert.equal(resolve(page), undefined)
})

test("a hold in either session, the detail or the transcript prevents a running turn", () => {
  for (const read of [summary, session, (page) => page.detail]) {
    rejectAt(read, [
      { actionRequired: true },
      { actionRequiredKind: "approval" },
      { pendingPlanApproval: true },
      { pendingQuestion: { questionId: "q" } },
      { updateGate: { harnessId: "codex", harnessName: "Codex" } },
      { autoResume: {} },
      { blocked: true }
    ])
  }
  rejectAt(
    (page) => page.detail,
    [
      { goal: { status: "active" } },
      { backgroundTasks: [{ status: "running" }] },
      { setupActivities: [{ kind: "worktree.setup", state: "started" }] },
      { setupActivities: [{ kind: "sandbox.restore", state: "completed" }] }
    ]
  )
  rejectAt(assistant, [
    { interactions: [{ kind: "question", id: "q" }] },
    { setupRequests: [{ questionId: "q", presentation: "pluginSetup" }] },
    { pluginSetups: [{ state: "pending" }] }
  ])
})

test("pending human follow-ups coexist with a running turn without changing its identity", () => {
  const page = running()
  const key = resolve(page)
  assert.ok(key)
  const followup = { id: "queued", sessionId, createdAt, updatedAt: later, text: "Next" }
  page.detail.promptQueue.push(followup)
  assert.equal(resolve(page), key)
  followup.steered = true
  assert.equal(resolve(page), key)
  for (const promptQueue of [
    undefined,
    [null],
    [followup, { ...followup, id: "QUEUED" }],
    [{ ...followup, origin: "system" }],
    [{ ...followup, sentByAgentId: "another" }],
    [{ ...followup, sessionId: "another" }]
  ]) {
    page.detail.promptQueue = promptQueue
    assert.equal(resolve(page), undefined)
  }
})

test("incomplete snapshots cannot supply a running turn", () => {
  assert.equal(runningTurn(), undefined)
  rejectAt((page) => page.navigation, [{ deleted: [] }, { eventCursor: -1 }])
  rejectAt(
    (page) => page.detail,
    [
      { hasNewer: true },
      { hasNewer: undefined },
      { eventCursor: undefined },
      { items: null },
      { conversation: [] },
      { items: [], conversation: [] }
    ]
  )
})

test("only the unique generating assistant at the end of a current page can own a turn", () => {
  rejectAt(assistant, [
    { role: "user" },
    { sessionId: "another" },
    { id: "QUESTION" },
    { sequence: 1 },
    { sequence: 2.5 },
    { sequence: Number.MAX_SAFE_INTEGER + 1 },
    { turnId: " " },
    { startedAt: undefined },
    { isGenerating: false },
    { endedAt: later },
    { stopReason: "cancelled" },
    { stopDetail: "Failed" },
    { stopKind: "pausedForUpdate" },
    { retryable: true },
    { compaction: "started" },
    { phase: "analysis" }
  ])
  const page = running()
  const { detail } = page
  const earlier = { ...assistant(page), id: "older", sequence: 0, turnId: "other-turn" }
  detail.items.unshift(earlier)
  mirrorTranscript(detail)
  assert.equal(resolve(page), undefined)
  earlier.isGenerating = false
  mirrorTranscript(detail)
  assert.ok(resolve(page))
  earlier.turnId = assistant(page).turnId
  assert.equal(resolve(page), undefined)

  earlier.turnId = "other-turn"
  detail.items.push({ ...detail.items[1], id: "new-user", sequence: 3, messageId: "next" })
  mirrorTranscript(detail)
  assert.equal(resolve(page), undefined)
})

test("a system, app or agent message cannot establish a human exchange", () => {
  for (const read of [assistant, (page) => page.detail.items[0]]) {
    rejectAt(read, [
      { initiatedBy: "agent" },
      { origin: "event" },
      { origin: "fork" },
      { attribution: { kind: "app", viewId: "app" } },
      { sentByAgentId: "agent" },
      { sentByAgentMachineId: "machine" }
    ])
  }
})

test("the conversation mirror must agree within each snapshot", () => {
  rejectAt(
    (page) => page.detail.conversation.at(-1),
    [
      { id: "other" },
      { sessionId: "other" },
      { role: "user" },
      { createdAt: later },
      { text: "stale" },
      { isGenerating: false },
      { messageId: "other" },
      { attachments: [{ fileId: "different" }] },
      { turnId: "other-turn" },
      { stopKind: "interrupted" }
    ]
  )
})

function running() {
  const page = chat()
  setSession(page, { sidebarState: "inProgress", workingStartedAt: createdAt })
  page.detail.items[0].messageId = messageId
  const item = assistant(page)
  delete item.phase
  Object.assign(item, {
    turnId: "provider-turn",
    startedAt: createdAt,
    updatedAt: createdAt,
    isGenerating: true,
    text: ""
  })
  mirrorTranscript(page.detail)
  return page
}

function continuation(first, sequence) {
  const next = {
    ...first,
    sequence,
    id: "continued",
    createdAt: later,
    updatedAt: later,
    startedAt: later
  }
  delete first.turnId
  Object.assign(first, { isGenerating: false, endedAt: later, updatedAt: later, hasDetails: true })
  return next
}

function replaceSession(page) {
  const id = "another-session"
  page.expected.id = id
  page.navigation.workspaces[0].mainSessionId = id
  page.navigation.panes[0].resourceId = id
  setSession(page, { id })
  for (const item of page.detail.items) item.sessionId = id
}

function resolve({ expected, navigation, detail }) {
  return runningTurn(expected, navigation, detail)
}

function assistant(page) {
  return page.detail.items.at(-1)
}

function summary(page) {
  return page.navigation.sessions[0]
}

function session(page) {
  return page.detail.session
}

function assertChanged(page, prior) {
  const current = resolve(page)
  assert.ok(prior)
  assert.ok(current)
  assert.notEqual(current, prior)
}

function rejectAt(read, changes) {
  for (const change of changes) {
    const page = running()
    const target = read(page)
    Object.assign(target, change)
    if (page.detail.items?.includes(target)) mirrorTranscript(page.detail)
    assert.equal(resolve(page), undefined, Object.keys(change).join(", "))
  }
}
