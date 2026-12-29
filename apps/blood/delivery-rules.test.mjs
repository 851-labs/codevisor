import assert from "node:assert/strict"
import { test } from "node:test"

import {
  chat,
  createdAt,
  later,
  messageId,
  option,
  select,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { accepted, destination } from "./delivery-rules.mjs"

test("presentation and read changes leave the private destination unchanged", () => {
  const page = chat()
  const before = structuredClone(page)
  const target = resolve(page)
  assert.equal(target.sessionId, sessionId)
  assert.equal(target.harnessId, "codex")
  assert.equal(target.agentSessionId, "native-thread")
  assert.deepEqual(page, before)
  assert.doesNotMatch(JSON.stringify(target), /private|gpt-|high|standard|account|\/project/)

  const { navigation, detail } = page
  navigation.eventCursor++
  navigation.panes[0].title = "Renamed"
  navigation.panes[0].revision++
  detail.eventCursor++
  detail.items[1].interactions = [{ id: "q", kind: "question", answer: { outcome: "answered" } }]
  detail.backgroundTasks = [{ id: "task", status: "completed" }]
  detail.setupActivities = [{ kind: "project.setup", state: "completed" }]
  detail.session.sidebarState = "unread"
  detail.session.unreadCount = 1
  detail.session.configSelections = { speed: "standard", effort: "high", model: "gpt-5.4" }
  const [model] = detail.stateUpdates[0].configOptions
  model.name = "Language model"
  model.options.reverse()
  detail.stateUpdates[0].configOptions.reverse()
  detail.stateUpdates.unshift({ sessionUpdate: "config_option_update", configOptions: [] })
  assert.deepEqual(resolve(page), target)
})

test("a side chat can use its own worktree and a grouped model without a pinned account", () => {
  const page = worktreeChat()
  const target = resolve(page)
  assert.equal(target.harnessId, "pi")
  assert.equal(target.worktreeId, "tree")
  assert.equal(target.worktreeName, "topic")

  const { navigation, detail } = page
  navigation.checkouts.push({ ...navigation.checkouts[0], id: "retired", retiredAt: later })
  assert.deepEqual(resolve(page), target)
  detail.session.cwd = navigation.workspaces[0].rootDirectory
  assert.equal(resolve(page), undefined)
})

test("a worktree name cannot resolve to conflicting live checkouts", () => {
  const page = worktreeChat()
  const { checkouts } = page.navigation
  checkouts.push({ ...checkouts[0], id: "copy", worktreeId: "other", path: "/old/topic" })
  assert.equal(resolve(page), undefined)
  checkouts.pop()
  page.detail.session.worktreeName = "old"
  assert.equal(resolve(page), undefined)
})

test("a new agent, account, mode, selection or replacement pane changes the destination", () => {
  const target = resolve(chat())
  const changes = [
    (page) => setSession(page, { agentSessionId: "another-thread" }),
    (page) => setSession(page, { harnessAccountId: "another-account" }),
    (page) => setSession(page, { harnessId: "cursor" }),
    (page) => Object.assign(page.navigation.panes[0], { createdAt: later }),
    (page) => Object.assign(page.detail.stateUpdates[1], { currentModeId: "read-only" }),
    (page) => select(page, "model", "gpt-5.3-codex"),
    (page) => select(page, "effort", "medium"),
    (page) => select(page, "speed", "fast")
  ]
  for (const change of changes) {
    const page = chat()
    change(page)
    const next = resolve(page)
    assert.equal(next.sessionId, sessionId)
    assert.notDeepEqual(next, target)
  }
})

test("each route identity must still resolve to one live local owner", () => {
  for (const key of Object.keys(chat().expected)) {
    const page = chat()
    page.expected[key] += "-other"
    assert.equal(resolve(page), undefined, key)
  }
  for (const key of ["projects", "workspaces", "sessions", "panes", "checkouts"]) {
    const page = chat()
    const rows = page.navigation[key]
    const [row] = rows
    rows.push({ ...row, id: row.id.toUpperCase() })
    assert.equal(resolve(page), undefined, key)
    rows.length = 0
    assert.equal(resolve(page), undefined, key)
  }
})

test("bot, sandbox and archived workspaces cannot supply an ordinary chat", () => {
  rejectChanges((page) => page.navigation.projects[0], [{ isBot: true }, { locations: [] }])
  rejectChanges(
    (page) => page.navigation.projects[0].locations[0],
    [{ serverId: "remote" }, { projectId: "other" }, { folderPath: "/different" }]
  )
  rejectChanges(
    (page) => page.navigation.workspaces[0],
    [
      { isArchived: true },
      { archivedAt: later },
      { projectId: "other" },
      { serverId: "remote" },
      { labels: { "codevisor-sandbox": "box" } },
      { labels: { "codevisor-sandbox-restore": "box" } },
      { rootDirectory: "/different" }
    ]
  )
})

test("a chat pane cannot redirect the prompt or revive a retired checkout", () => {
  rejectChanges(
    (page) => page.navigation.panes[0],
    [
      { workspaceId: "different" },
      { providerId: "custom" },
      { paneType: "terminal" },
      { resourceKind: "file" },
      { resourceServerId: "remote" },
      { resourceId: "other" },
      { checkoutId: "different" }
    ]
  )
  rejectChanges(
    (page) => page.navigation.checkouts[0],
    [
      { retiredAt: later },
      { serverId: "remote" },
      { projectId: "other" },
      { path: "/project/child" }
    ]
  )
  for (const key of ["checkouts", "panes", "workspaces", "sessions"]) {
    const page = chat()
    const rows = page.navigation[key]
    rows.push({ ...rows[0], id: "other" })
    assert.equal(resolve(page), undefined, key)
  }
})

test("both copies of the chat must be ordinary, local and free of outstanding actions", () => {
  for (const read of [(page) => page.navigation.sessions[0], (page) => page.detail.session]) {
    rejectChanges(read, [
      { serverId: "remote" },
      { projectId: "other" },
      { workspaceId: "other" },
      { createdAt: later },
      { origin: "imported" },
      { checkoutId: "other" },
      { checkoutId: undefined },
      { cwd: undefined },
      { cwd: "/project/" },
      { isArchived: true },
      { archivedAt: later },
      { disabled: true },
      { isDetached: true },
      { createdBy: "agent" },
      { createdByAgentId: "parent" },
      { latestBotMessage: { text: "hello", attachmentNames: [] } },
      { labels: { "codevisor-restored-agent-session": "native-thread" } },
      { sidebarState: "inProgress" },
      { sidebarState: "waitingForUser" },
      { sidebarState: "errored" },
      { sidebarState: undefined },
      { workingStartedAt: later },
      { talkingToAgent: true },
      { actionRequired: true },
      { actionRequiredKind: "approval" },
      { pendingPlanApproval: true },
      { hasUnreadError: true },
      { lastTurnFailure: "usageLimit" },
      { unavailableConfigSelections: { model: "retired" } }
    ])
  }
})

test("the detail must confirm a finished turn and an empty queue without any holds", () => {
  const queued = { id: messageId, sessionId, text: "next", createdAt, updatedAt: later }
  rejectChanges(
    (page) => page.detail,
    [
      { items: [], conversation: [] },
      { items: null },
      { conversation: [] },
      { hasNewer: true },
      { blocked: true },
      { promptQueue: undefined },
      { promptQueue: [queued] },
      { promptQueue: [{ ...queued, steered: true }] },
      { pendingQuestion: { sessionUpdate: "question", questionId: "q", questions: [] } },
      { pendingPlanApproval: true },
      { updateGate: { harnessId: "codex", harnessName: "Codex" } },
      { autoResume: {} },
      { goal: { status: "active", objective: "continue" } },
      { backgroundTasks: [{ id: "task", status: "running" }] },
      { setupActivities: [{ kind: "worktree.setup", state: "started" }] },
      { setupActivities: [{ kind: "sandbox.restore", state: "completed" }] }
    ]
  )
  rejectChanges((page) => page.detail.items[0], [{ sessionId: "other" }, { isGenerating: true }])
  rejectChanges(
    (page) => page.detail.items[1],
    [
      { phase: "commentary" },
      { stopKind: "pausedForUpdate" },
      { interactions: [{ id: "q", kind: "question" }] },
      { setupRequests: [{ questionId: "q", presentation: "pluginSetup" }] },
      { pluginSetups: [{ id: "plugin", state: "pending" }] }
    ]
  )
  rejectChanges((page) => page.detail.conversation[1], [{ isGenerating: true }, { id: "other" }])
})

test("a native session with only a first prompt is still waiting for its first reply", () => {
  const page = chat()
  page.detail.items.pop()
  page.detail.conversation.pop()
  assert.equal(resolve(page), undefined)
})

test("a missing, deferred, custom or changed runtime cannot receive a follow-up", () => {
  for (const change of [
    { agentSessionId: undefined },
    { agentSessionId: "" },
    { agentSessionId: " " },
    { harnessId: "" },
    { harnessId: "custom:command" },
    { harnessId: "unknown" },
    { configSelections: null },
    { configSelections: { model: "gpt-5.3-codex" } },
    { configSelections: { model: "gpt-5.4", private: "value" } }
  ]) {
    const page = chat()
    setSession(page, change)
    assert.equal(resolve(page), undefined, JSON.stringify(change))
  }
  rejectChanges(
    (page) => page.detail.session,
    [
      { agentSessionId: "other" },
      { harnessId: "claude-code" },
      { harnessAccountId: "other" },
      { configSelections: { model: "gpt-5.4" } }
    ]
  )
})

test("only the latest option snapshot can verify the selected model and settings", () => {
  const { configOptions } = chat().detail.stateUpdates[0]
  const [model, effort, speed] = configOptions
  const custom = option("custom", "custom", "private", "other")
  const disabled = { ...model.options[0], disabled: true }
  const group = { group: "second", name: "Other", options: model.options }
  for (const options of [
    undefined,
    [],
    [effort, speed],
    [...configOptions, model],
    [...configOptions, custom],
    [{ ...model, options: [] }, effort, speed],
    [{ ...model, options: [disabled] }, effort, speed],
    [{ ...model, options: [{ ...group, enabled: false }] }, effort, speed],
    [{ ...model, options: [model.options[0], group] }, effort, speed],
    [{ ...model, options: [model.options[0], model.options[0]] }, effort, speed],
    [model, { ...effort, currentValue: "medium" }, speed],
    [model, effort, { ...speed, options: [speed.options[1]] }]
  ]) {
    const page = chat()
    page.detail.stateUpdates.push({ sessionUpdate: "config_option_update", configOptions: options })
    assert.equal(resolve(page), undefined, JSON.stringify(options))
  }
})

test("model settings bind defaults and saved choices by exact ID without exposing values", () => {
  const page = chat()
  const baseline = resolve(page)
  const { configOptions } = page.detail.stateUpdates[0]
  const style = option("style", "model_config", "brief", "full")
  configOptions.push(style)
  const defaults = resolve(page)
  assert.equal(defaults?.sessionId, sessionId)
  assert.notEqual(defaults.configuration, baseline.configuration)

  const format = option("format", "model_config", "fine / 詳細", "plain")
  format.options = [{ group: "detail", name: "Detail", options: format.options }]
  configOptions.push(format)
  const grouped = resolve(page)
  assert.equal(grouped?.sessionId, sessionId)
  assert.notEqual(grouped.configuration, defaults.configuration)
  assert.doesNotMatch(JSON.stringify(grouped), /style|brief|format|詳細/)

  configOptions.reverse()
  style.name = "Response style"
  style.options.reverse()
  assert.deepEqual(resolve(page), grouped)
  style.currentValue = "full"
  const changed = resolve(page)
  assert.notEqual(changed.configuration, grouped.configuration)
  select(page, "style", "full")
  const saved = resolve(page)
  assert.notEqual(saved.configuration, changed.configuration)

  page.detail.session.configSelections.style = "brief"
  assert.equal(resolve(page), undefined)
  page.navigation.sessions[0].configSelections.style = "brief"
  assert.equal(resolve(page), undefined)
})

test("provider IDs keep their model, effort, speed and mode roles", () => {
  const page = chat()
  const { configOptions } = page.detail.stateUpdates[0]
  const [model, effort, speed] = configOptions
  model.id = "engine"
  effort.id = "budget"
  speed.id = "tier"
  const mode = option("permissions", "mode", "agent", "plan")
  configOptions.push(mode)
  setSession(page, {
    configSelections: { engine: "gpt-5.4", budget: "high", tier: "standard" }
  })
  const target = resolve(page)
  assert.equal(target?.sessionId, sessionId)

  mode.currentValue = "plan"
  assert.equal(resolve(page), undefined)
  mode.currentValue = "agent"
  speed.category = "model_config"
  assert.notEqual(resolve(page).configuration, target.configuration)
})

test("settings cannot come from a conflicting session, harness or incomplete update", () => {
  rejectChanges(
    (page) => page.detail.stateUpdates[0],
    [
      { sessionId: "other" },
      { serverId: "remote" },
      { agentSessionId: "different-thread" },
      { harnessId: "pi" },
      { harnessAccountId: "different-account" },
      { status: "pending" },
      { disabled: true }
    ]
  )
})

test("every extra field must be a safe, unambiguous select in the latest snapshot", () => {
  const style = option("style", "model_config", "brief", "full")
  const [selected, other] = style.options
  const group = { group: "first", name: "First", options: [selected] }
  for (const extra of [
    [style, style],
    [{ ...style, id: "constructor" }],
    [{ ...style, id: "reasoning" }],
    [{ ...style, id: "mode" }],
    [{ ...style, id: "style\u200b" }],
    [{ ...style, category: undefined }],
    [{ ...style, category: "model" }],
    [{ ...style, category: "thought_level" }],
    [{ ...style, category: "speed" }],
    [option("mode", "mode", "agent", "plan"), option("access", "mode", "agent", "plan")],
    [{ ...style, type: "boolean" }],
    [{ ...style, blocked: true }],
    [{ ...style, status: "pending" }],
    [{ ...style, hidden: true }],
    [{ ...style, currentValue: "missing" }],
    [{ ...style, options: [other, group] }],
    [{ ...style, options: [{ ...selected, disabled: true }] }],
    [{ ...style, options: [{ ...group, enabled: false }] }],
    [{ ...style, options: [group, { ...group, group: "second" }] }],
    Array.from({ length: 16 }, (_, i) => ({ ...style, id: "setting-" + i }))
  ]) {
    const page = chat()
    page.detail.stateUpdates[0].configOptions.push(...extra)
    assert.equal(resolve(page), undefined, JSON.stringify(extra))
  }
})

test("a new default model changes the destination even when there are no saved choices", () => {
  const page = worktreeChat()
  const target = resolve(page)
  const [model] = page.detail.stateUpdates[0].configOptions
  const [group] = model.options
  model.currentValue = "openai/gpt-5.3-codex"
  const changed = resolve(page)
  assert.equal(changed.harnessId, "pi")
  assert.notDeepEqual(changed, target)

  group.options.pop()
  assert.equal(resolve(page), undefined)
})

test("a local receipt confirms placement for this session and this prompt", () => {
  const receipt = { accepted: true, sessionId, queueItemId: messageId, delivered: "sent" }
  for (const delivered of ["sent", "steered", "queued"]) {
    assert.equal(accepted({ ...receipt, delivered }, sessionId, messageId), true)
  }
  const declined = { ...receipt, delivered: "queued", steerDeclined: true }
  assert.equal(accepted(declined, sessionId, messageId), true)
  for (const invalid of [
    null,
    { accepted: true, sessionId },
    { ...receipt, accepted: false },
    { ...receipt, accepted: "true" },
    { ...receipt, sessionId: "other" },
    { ...receipt, sessionId: sessionId.toUpperCase() },
    { ...receipt, queueItemId: "other" },
    { ...receipt, queueItemId: messageId.toUpperCase() },
    { ...receipt, queueItemId: undefined },
    { ...receipt, delivered: undefined },
    { ...receipt, delivered: "pending" },
    { ...receipt, steerDeclined: true },
    { ...declined, delivered: "steered" },
    { ...declined, steerDeclined: "false" }
  ]) {
    assert.equal(accepted(invalid, sessionId, messageId), false, JSON.stringify(invalid))
  }
  assert.equal(accepted({ ...receipt, queueItemId: "" }, sessionId, ""), false)
})

function resolve({ expected, navigation, detail }) {
  return destination(expected, navigation, detail)
}

function rejectChanges(read, changes) {
  for (const change of changes) {
    const page = chat()
    Object.assign(read(page), change)
    assert.equal(resolve(page), undefined, Object.keys(change).join(", "))
  }
}

function worktreeChat() {
  const page = chat()
  const { expected, navigation, detail } = page
  expected.root = "/worktrees.noindex/project/topic"
  expected.checkout = "branch"
  navigation.workspaces[0].mainSessionId = "main"
  navigation.sessions.push({ ...navigation.sessions[0], id: "main", agentSessionId: "main-thread" })
  navigation.panes.push({ ...navigation.panes[0], id: "main-pane", resourceId: "main" })
  navigation.panes[0].checkoutId = "branch"
  navigation.checkouts.unshift({
    ...navigation.checkouts[0],
    id: "branch",
    path: expected.root,
    worktreeName: "topic",
    worktreeId: "tree"
  })
  const model = option("model", "model", "openai/gpt-5.4", "openai/gpt-5.3-codex")
  model.options = [{ group: "openai", name: "OpenAI", options: model.options }]
  detail.stateUpdates = [{ sessionUpdate: "config_option_update", configOptions: [model] }]
  setSession(page, {
    checkoutId: "branch",
    cwd: expected.root,
    worktreeName: "topic",
    harnessId: "pi",
    harnessAccountId: undefined,
    configSelections: undefined
  })
  return page
}
