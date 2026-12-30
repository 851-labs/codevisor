import assert from "node:assert/strict"
import { realpathSync } from "node:fs"
import { test } from "node:test"

import { deferredChat } from "./deferred-chat.mjs"
import { chat, createdAt, later, messageId, sessionId, setSession } from "./delivery-fixture.mjs"
import { checkoutIdentity, Delivery } from "./delivery.mjs"
import { duringUpload, fileIds, stagedFiles } from "./prompt-fixture.mjs"

test("a promoted Swift chat keeps its own pane and can start without saved settings", () => {
  const data = deferred()
  const { navigation, detail } = data
  const [pane] = navigation.panes
  Object.assign(pane, { revision: 2, updatedAt: later, resourceServerId: "local" })
  setSession(data, {
    title: "New Chat",
    sidebarStateChangedAt: createdAt,
    latestAttentionSequence: 0,
    lastSeenAttentionSequence: 0,
    unreadCount: 0,
    usage: {}
  })
  detail.usage = {}
  const before = structuredClone(data)
  const verify = offer(data)
  assert.equal(verify(navigation, detail, []), undefined)
  assert.deepEqual(data, before)

  navigation.eventCursor++
  pane.title = "Renamed"
  pane.revision++
  detail.eventCursor++
  assert.equal(verify(navigation, detail, []), undefined)
})

test("a user side chat can share an empty agent ID with another chat", () => {
  const data = deferred()
  const { navigation, detail } = data
  const [side] = navigation.sessions
  const [pane] = navigation.panes
  navigation.workspaces[0].mainSessionId = "main"
  navigation.sessions.push({ ...side, id: "main" })
  navigation.panes.push({ ...pane, id: "main-pane", resourceId: "main" })
  setSession(data, { createdBy: "user", configSelections: {} })
  delete side.harnessAccountId
  delete detail.session.harnessAccountId
  const verify = offer(data)
  assert.equal(verify(navigation, detail, []), undefined)

  const main = navigation.sessions[1]
  main.createdAt = later
  assert.throws(() => verify(navigation, detail, []), /changed/)
  main.workspaceId = "other"
  assert.equal(offer(data), undefined)
})

test("changing the saved model during an attachment upload blocks the first post", async () => {
  const data = deferred(realpathSync.native(import.meta.dirname))
  const { expected, navigation, detail } = data
  setSession(data, { configSelections: { model: "small" } })
  const verify = offer(data)
  const checkout = checkoutIdentity(expected.root)
  const files = stagedFiles()
  const sent = []
  const delivery = new Delivery({
    files,
    check: () => structuredClone({ navigation, page: detail, queue: [] }),
    post: (id) => sent.push(id)
  })

  const send = () => delivery.opening(expected, messageId, "Review", checkout, verify, fileIds)
  const result = await duringUpload(files, send, () => {
    setSession(data, { configSelections: { model: "large" } })
  })
  assert.equal(result, "blocked")
  assert.deepEqual(files.uploads, [fileIds])
  assert.deepEqual(sent, [])
})

test("retry confirms a lost receipt after agent creation without a second post", async () => {
  const data = deferred(realpathSync.native(import.meta.dirname))
  const { expected, navigation, detail } = data
  const verify = offer(data)
  const sent = []
  const delivery = new Delivery({
    check: () => structuredClone({ navigation, page: detail, queue: [] }),
    post(id, body, validate) {
      validate(structuredClone(detail))
      sent.push([id, body.delivery, body.text, body.messageId])
      throw new Error("Lost reply")
    }
  })

  const text = "Start here"
  const checkout = checkoutIdentity(expected.root)
  const result = await delivery.opening(expected, messageId, text, checkout, verify)
  assert.equal(result, "unknown")
  setSession(data, { agentSessionId: "started", sidebarState: "inProgress" })
  detail.eventCursor++
  detail.items.push({ id: "first", sessionId, role: "user", messageId, text, sequence: 1 })
  detail.conversation.push({ id: "first", role: "user", messageId, text })
  const retry = { session: sessionId, ticket: messageId, text, retry: true }
  assert.equal(await delivery.submit(retry), "accepted")
  assert.equal(await delivery.reconcile(expected, detail), messageId)
  assert.deepEqual(sent, [[sessionId, "queue", text, messageId]])
  assert.equal(offer(data), undefined)
})

test("both copies must explicitly identify the same deferred chat and configuration", () => {
  for (const read of [(data) => data.navigation.sessions[0], (data) => data.detail.session]) {
    const data = deferred()
    delete read(data).agentSessionId
    assert.equal(offer(data), undefined)
    rejectChanges(read, [
      { agentSessionId: "started" },
      { harnessId: "claude-code" },
      { harnessAccountId: "another" },
      { configSelections: { model: "other" } },
      { createdAt: later },
      { checkoutId: "another" }
    ])
  }
})

test("a deferred chat rejects runtimes, untrusted harnesses and permission overrides", () => {
  rejectSessions([
    { agentSessionId: undefined },
    { agentSessionId: null },
    { agentSessionId: " " },
    { agentSessionId: "existing" },
    { harnessId: "" },
    { harnessId: "custom" },
    { harnessAccountId: "" },
    { unavailableConfigSelections: { model: "retired" } },
    { configSelections: null },
    { configSelections: [] },
    { configSelections: { model: " " } },
    { configSelections: { model: "default" } },
    { configSelections: { model: "file:///private-model" } },
    { configSelections: { model: "private-account" } },
    { configSelections: { model: "large", effort: "unlimited" } },
    { configSelections: { model: "large", speed: "elevated" } },
    { configSelections: { model: 1 } },
    { configSelections: { effort: "high" } },
    { configSelections: { model: "large", effort: "high", reasoning: "low" } },
    { configSelections: { model: "large", mode: "agent-full-access" } },
    { configSelections: { model: "large", permissions: "allow" } }
  ])
})

test("a saved model is bound to its original settings even if both copies change in place", () => {
  const data = deferred()
  const { navigation, detail } = data
  setSession(data, { configSelections: { model: "provider/large", effort: "high", speed: "fast" } })
  const verify = offer(data)
  detail.session.configSelections = { speed: "fast", effort: "high", model: "provider/large" }
  assert.equal(verify(navigation, detail, []), undefined)

  navigation.sessions[0].configSelections.effort = "low"
  detail.session.configSelections.effort = "low"
  assert.throws(() => verify(navigation, detail, []), /changed/)
})

test("foreign, forked and previously active sessions never get a first prompt", () => {
  rejectSessions([
    { origin: "imported" },
    { createdBy: "agent" },
    { createdByAgentId: "owner" },
    { createdByAgentMachineId: "local" },
    { forkedFromAgentId: "parent" },
    { forkedFromAgentMachineId: "remote" },
    { latestBotMessage: {} },
    { isDetached: true },
    { labels: { "codevisor-restored-agent-session": "old" } },
    { cwd: "/other" },
    { checkoutId: undefined },
    { worktreeName: "topic" },
    { updatedAt: createdAt },
    { sidebarState: "unread" },
    { sidebarStateChangedAt: "" },
    { workingStartedAt: later },
    { lastTurnFailure: "error" },
    { hasUnreadError: true },
    { actionRequired: true },
    { actionRequiredKind: "approval" },
    { pendingPlanApproval: true },
    { talkingToAgent: true },
    { latestAttentionSequence: 1 },
    { lastSeenAttentionSequence: 1 },
    { unreadCount: 1 },
    { usage: { inputTokens: 1 } }
  ])
})

test("reading an otherwise untouched chat can refresh its sidebar timestamp", () => {
  const data = deferred()
  const verify = offer(data)
  setSession(data, { sidebarStateChangedAt: later })
  assert.equal(verify(data.navigation, data.detail, []), undefined)
  assert.ok(offer(data))
})

test("a unique local membership and an explicit live checkout are required", () => {
  for (const key of ["projects", "workspaces", "sessions", "panes", "checkouts"]) {
    const data = deferred()
    const rows = data.navigation[key]
    rows.push({ ...rows[0], id: rows[0].id.toUpperCase() })
    assert.equal(offer(data), undefined, key)
    rows.length = 0
    assert.equal(offer(data), undefined, key)
  }
  rejectChanges((data) => data.navigation, [{ deleted: [] }])
  rejectChanges((data) => data.navigation.projects[0], [{ isBot: true }, { locations: [] }])
  rejectChanges(
    (data) => data.navigation.workspaces[0],
    [
      { isArchived: true },
      { mainSessionId: "missing" },
      { defaultCheckoutId: undefined },
      { labels: { "codevisor-sandbox": "box" } }
    ]
  )
  rejectChanges(
    (data) => data.navigation.checkouts[0],
    [{ path: "/other" }, { retiredAt: later }, { serverId: "remote" }]
  )
  rejectChanges(
    (data) => data.navigation.panes[0],
    [
      { checkoutId: undefined },
      { resourceServerId: "remote" },
      { resourceId: "other" },
      { paneType: "terminal" }
    ]
  )
})

test("malformed or overlapping project registrations cannot supply a local checkout", () => {
  for (const serverId of [42, "LOCAL"]) {
    const data = deferred()
    const { locations } = data.navigation.projects[0]
    locations.push({ ...locations[0], id: "second", serverId })
    assert.equal(offer(data), undefined)
  }

  const data = deferred()
  const [project] = data.navigation.projects
  const other = { ...project.locations[0], id: "second", projectId: "other", serverId: "remote" }
  data.navigation.projects.push({ ...project, id: "other", locations: [other] })
  const verify = offer(data)
  assert.equal(verify(data.navigation, data.detail, []), undefined)
  other.serverId = "local"
  assert.throws(() => verify(data.navigation, data.detail, []), /changed/)
})

test("an incomplete transcript or a hold blocks the offer", () => {
  for (const field of ["items", "conversation", "stateUpdates", "backgroundTasks", "promptQueue"]) {
    rejectChanges((data) => data.detail, [{ [field]: undefined }, { [field]: [{ id: "prior" }] }])
  }
  rejectChanges(
    (data) => data.detail,
    [
      { hasMore: true },
      { hasNewer: undefined },
      { nextBefore: "1" },
      { nextAfter: "after:1" },
      { pendingQuestion: { questions: [{ isApproval: true }] } },
      { pendingPlanApproval: true },
      { updateGate: { harnessId: "codex" } },
      { autoResume: {} },
      { usage: { totalTokens: 1 } },
      { goal: { status: "complete" } },
      { skills: { skills: [] } },
      { sessionPlan: { entries: [] } },
      { blocked: true },
      { setupActivities: undefined }
    ]
  )
})

test("only completed setup for this project and managed checkout can precede a prompt", () => {
  const data = deferred("/trees/topic")
  const { navigation, detail } = data
  const [location] = navigation.projects[0].locations
  Object.assign(location, { folderPath: "/project", isGitRepository: true })
  Object.assign(navigation.checkouts[0], { worktreeId: "tree", worktreeName: "topic" })
  setSession(data, { worktreeName: "topic" })
  const project = {
    kind: "project.setup",
    projectId: "project",
    subjectId: "project",
    state: "completed",
    folderPath: "/project"
  }
  const tree = {
    kind: "worktree.setup",
    projectId: "project",
    subjectId: "tree",
    state: "completed",
    worktreeId: "tree",
    name: "topic",
    branch: "codevisor/topic"
  }
  detail.setupActivities = [project, tree]
  const verify = offer(data)
  assert.equal(verify(navigation, detail, []), undefined)
  const mirror = { ...tree, subjectId: detail.session.id }
  detail.setupActivities = [mirror, project, tree]
  assert.equal(verify(navigation, detail, []), undefined)
  for (const activities of [
    [tree, tree],
    [mirror],
    [tree, { ...mirror, branch: "another" }],
    [tree, { ...mirror, name: "another" }],
    [tree, { ...mirror, subjectId: "another" }],
    [mirror, { ...tree, worktreeId: "another" }],
    [{ ...project, folderPath: "/trees/topic" }],
    [{ ...tree, state: "started" }],
    [{ ...tree, subjectId: "other" }],
    [{ ...tree, kind: "sandbox.restore" }],
    [{ ...tree, resource: { itemId: "setup:other", entryKey: tree.kind } }]
  ]) {
    detail.setupActivities = activities
    assert.equal(offer(data), undefined, JSON.stringify(activities))
  }
})

test("verification checks both queues and rejects an offer after independent changes", () => {
  const data = deferred()
  const verify = offer(data)
  for (const queue of [undefined, {}, [{ id: "waiting" }]]) {
    assert.throws(() => verify(data.navigation, data.detail, queue), /queue/)
  }
  for (const change of [
    (page) => page.detail.promptQueue.push({ id: "next" }),
    (page) => setSession(page, { agentSessionId: "started" }),
    (page) => setSession(page, { harnessId: "pi" }),
    (page) => setSession(page, { harnessAccountId: "replacement" }),
    (page) => setSession(page, { configSelections: { model: "large" } }),
    (page) => Object.assign(page.navigation.panes[0], { createdAt: later }),
    (page) => Object.assign(page.navigation.projects[0].locations[0], { id: "replacement" })
  ]) {
    const fresh = structuredClone(data)
    change(fresh)
    assert.throws(() => verify(fresh.navigation, fresh.detail, []), /changed/)
  }
})

test("each cursor must be valid and stay current across successive delivery checks", () => {
  for (const key of ["navigation", "detail"]) {
    for (const eventCursor of [undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const data = deferred()
      data[key].eventCursor = eventCursor
      assert.equal(offer(data), undefined, key)
    }
    const data = deferred()
    const verify = offer(data)
    data[key].eventCursor++
    assert.equal(verify(data.navigation, data.detail, []), undefined)
    data[key].eventCursor--
    assert.throws(() => verify(data.navigation, data.detail, []), /Stale/, key)
  }
})

function deferred(root) {
  const data = chat(root)
  setSession(data, { agentSessionId: "" })
  delete data.navigation.sessions[0].configSelections
  delete data.detail.session.configSelections
  Object.assign(data.detail, { items: [], conversation: [], stateUpdates: [] })
  return data
}

function offer({ expected, navigation, detail }) {
  return deferredChat(expected, navigation, detail)
}

function rejectSessions(changes) {
  for (const fields of changes) {
    const data = deferred()
    setSession(data, fields)
    assert.equal(offer(data), undefined, JSON.stringify(fields))
  }
}

function rejectChanges(read, changes) {
  for (const fields of changes) {
    const data = deferred()
    Object.assign(read(data), fields)
    assert.equal(offer(data), undefined, Object.keys(fields)[0])
  }
}

test("a removed opening skill cannot authorize a replacement first prompt on the failed ticket", async () => {
  const data = deferred(realpathSync.native(import.meta.dirname))
  const { expected, navigation, detail } = data
  const sent = []
  const skill = { name: "style", invocation: "/style", source: "Codevisor", hint: "" }
  const choices = []
  const delivery = new Delivery({
    skills: async () => choices,
    check: () => structuredClone({ navigation, page: detail, queue: [] }),
    post(id, body, validate) {
      validate(structuredClone(detail))
      sent.push([id, body.text])
      return { accepted: true, sessionId: id, queueItemId: body.messageId, delivered: "sent" }
    }
  })
  const text = "/style original"
  const checkout = checkoutIdentity(expected.root)
  const advertised = { skill, local: true, projectId: "project" }
  const result = await delivery.opening(
    expected,
    messageId,
    text,
    checkout,
    offer(data),
    [],
    advertised
  )
  assert.equal(result, "blocked")
  assert.equal(await delivery.retainOpening(expected, messageId), true)
  choices.push({ name: "style", source: "codevisor" })
  const action = { session: sessionId, ticket: messageId, retry: false }
  for (const draft of [text, "/style altered", "new draft"]) {
    assert.equal(await delivery.submit({ ...action, text: draft }), "blocked")
  }
  const ticket = delivery.offer(expected, navigation, detail)
  assert.ok(ticket && ticket !== messageId)
  assert.equal(await delivery.submit({ ...action, ticket, text }), "blocked")
  assert.deepEqual(sent, [])
  assert.equal(await delivery.submit({ ...action, ticket, text: "Ask again" }), "accepted")
  assert.deepEqual(sent, [[sessionId, "Ask again"]])
})
