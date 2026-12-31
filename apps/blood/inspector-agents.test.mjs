import assert from "node:assert/strict"
import { test } from "node:test"

import { chat, createdAt, later, sessionId } from "./delivery-fixture.mjs"
import { inspectorActivity } from "./inspector-activity.mjs"
import { agentRelations } from "./inspector-agents.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"

const info = { id: "local", kind: "local", machineId: "mac" }
const working = { sidebarState: "inProgress" }
const empty = { children: [] }

function agentOf(id) {
  return { createdByAgentId: id, createdByAgentMachineId: "local" }
}

function forkOf(id) {
  return { forkedFromAgentId: id, forkedFromAgentMachineId: "local" }
}

function family() {
  const { navigation } = chat()
  const [subject] = navigation.sessions
  const [workspace] = navigation.workspaces
  const [pane] = navigation.panes
  subject.title = "Main"

  function add(id, fields) {
    const session = {
      id,
      serverId: "local",
      projectId: "project",
      title: id,
      origin: "codevisor",
      createdAt: later,
      ...fields
    }
    navigation.sessions.push(session)
    return session
  }

  function attach(session, home = workspace) {
    session.workspaceId = home.id
    const tab = {
      ...pane,
      id: "pane-" + session.id,
      resourceId: session.id,
      workspaceId: home.id,
      title: "Private pane title"
    }
    navigation.panes.push(tab)
    return tab
  }

  function issue() {
    const { routes } = projectNavigation(info, navigation)
    const reads = []
    async function get(path) {
      reads.push(path)
      assert.equal(path, "navigation")
      return structuredClone(navigation)
    }
    const context = { info, routes, get, verifyTab }
    const read = (route = sessionId) => agentRelations(context, route)
    return { context, read, routes, reads }
  }

  return { navigation, subject, workspace, pane, add, attach, issue }
}

test("the focused tab shows its direct family across workspaces and projects, oldest first", async () => {
  const { navigation, workspace, add, attach, issue } = family()
  workspace.name = "Release notes"
  const focus = add("Focus", forkOf(sessionId.toUpperCase()))
  attach(focus)
  const side = add("Review", { ...agentOf("focus"), ...working, title: "  Check\nchanges " })
  attach(side)
  const fork = add("copy", { ...forkOf("Focus"), title: "Fork title", createdAt })
  const home = { ...workspace, id: "other", mainSessionId: fork.id, name: "Branch comparison" }
  navigation.workspaces.push(home)
  attach(fork, home)
  navigation.projects.push({ id: "docs", name: "Docs", createdAt, origin: "codevisor" })
  add("writer", {
    ...agentOf("Focus"),
    projectId: "docs",
    createdAt: "2026-04-13T18:10:30.000+01:00",
    title: "Write docs",
    agentSessionId: "private-provider-thread",
    harnessAccountId: "private-account",
    cwd: "/private/folder",
    configSelections: { token: "private-value" }
  })
  add("sibling", agentOf(sessionId))
  add("nested", agentOf("Review"))
  const { read, reads, routes } = issue()
  const before = structuredClone({ navigation, routes })

  assert.deepEqual(await read("Focus"), {
    parent: {
      id: sessionId,
      kind: "fork",
      title: "Release notes",
      status: "",
      available: true
    },
    children: [
      { id: "copy", kind: "fork", title: "Branch comparison", status: "", available: true },
      { id: "writer", kind: "agent", title: "Write docs", status: "", available: false },
      { id: "Review", kind: "agent", title: "Check changes", status: "working", available: true }
    ]
  })
  assert.deepEqual(reads, ["navigation"])
  assert.deepEqual({ navigation, routes }, before)
})

test("creation takes precedence over forking and detachment only severs the incoming link", async () => {
  const { add, attach, issue, subject } = family()
  const parent = add("Parent", { isDetached: true, ...agentOf("former") })
  Object.assign(subject, agentOf("PARENT"), forkOf("former"), working)
  add("former")
  const child = add("child", { ...agentOf(sessionId), ...forkOf("former") })
  attach(child)
  const { read } = issue()

  const children = [{ id: "child", title: "child", kind: "agent", status: "", available: true }]
  assert.deepEqual(await read(), {
    parent: { id: parent.id, title: "Parent", kind: "agent", status: "waiting", available: false },
    children
  })
  subject.isDetached = true
  assert.deepEqual(await read(), { children })
  child.isDetached = true
  assert.deepEqual(await read(), empty)
})

test("a real fork remains visible when there is no complete creator reference", async () => {
  const { add, issue } = family()
  add("fork", { ...forkOf(sessionId), createdByAgentId: "incomplete" })
  assert.deepEqual(await issue().read(), {
    children: [{ id: "fork", title: "fork", kind: "fork", status: "", available: false }]
  })
})

test("only complete references on the serving machine resolve to unique, active sessions", async () => {
  const { add, subject, issue } = family()
  Object.assign(subject, agentOf("old"))
  add("old", { archivedAt: later })
  add("duplicate", agentOf(sessionId))
  add("DUPLICATE", { private: true })
  add("creator-only", { createdByAgentId: sessionId })
  add("fork-only", { forkedFromAgentId: sessionId })
  add("unrelated", { createdBy: "agent", agentSessionId: sessionId })
  add("invalid/id", agentOf(sessionId))
  add("other", { ...forkOf(sessionId), forkedFromAgentMachineId: "remote" })
  const invalid = [
    { createdByAgentMachineId: info.machineId },
    { createdByAgentMachineId: "remote", ...forkOf(sessionId) },
    { serverId: "remote" },
    { machineId: "remote" },
    { isArchived: true },
    { archivedAt: later },
    { deletedAt: later },
    { isDetached: true },
    { isBot: true },
    { latestBotMessage: { text: "Private" } },
    { projectId: "missing" },
    { workspaceId: "missing" },
    { checkoutId: "missing" },
    { createdAt: "2026-02-30T12:00:00Z" }
  ]
  invalid.forEach((fields, i) => add("bad-" + i, { ...agentOf(sessionId), ...fields }))
  assert.deepEqual(await issue().read(), empty)
})

test("hidden sessions and their activity cannot leak through public relatives", async () => {
  const { add, issue, subject } = family()
  Object.assign(subject, forkOf("secret"))
  add("secret", { metadata: { private: true } })
  add("visible", agentOf(sessionId))
  const hidden = [
    { hidden: true },
    { isHidden: true },
    { visible: false },
    { private: true },
    { isPrivate: true },
    { redacted: true },
    { metadata: { sensitive: true } },
    { _meta: { visibility: "internal" } },
    { metadata: { audience: ["assistant"] } },
    { meta: { isHidden: true } },
    { partial: true },
    { annotations: { audience: ["user"], hidden: true } }
  ]
  for (const [i, fields] of hidden.entries()) {
    add("hidden-" + i, { ...agentOf(sessionId), ...fields })
    add("busy-" + i, { ...agentOf("visible"), ...working, ...fields })
  }
  assert.deepEqual(await issue().read(), {
    children: [{ id: "visible", title: "visible", kind: "agent", status: "", available: false }]
  })
})

test("status follows Swift request, work, owned child and failure priority", async () => {
  const { add, issue } = family()
  const request = { actionRequired: true, ...working }
  const cases = [
    [{ ...request, pendingPlanApproval: true }, "approval"],
    [{ ...request, actionRequiredKind: "approval" }, "approval"],
    [{ ...request, actionRequiredKind: "planApproval" }, "approval"],
    [{ ...request, actionRequiredKind: "question" }, "input"],
    [{ ...working, lastTurnFailure: "error" }, "working"],
    [{ lastTurnFailure: "error" }, "waiting"],
    [{ lastTurnFailure: "error" }, "failed"],
    [{ lastTurnFailure: "usageLimit" }, "limited"],
    [{ sidebarState: "unread", hasUnreadError: true, actionRequired: "true" }, ""]
  ]
  cases.forEach(([fields], i) => add("id-" + i, { ...forkOf(sessionId), ...fields }))
  add("busy", { ...agentOf("id-5"), ...working })
  add("running-fork", { ...forkOf("id-6"), ...working })
  add("detached", { ...agentOf("id-7"), ...working, isDetached: true })

  const { children } = await issue().read()
  assert.deepEqual(
    children.map((row) => row.status),
    cases.map(([, expected]) => expected)
  )
})

test("a tab is available only while the issued and current routes agree", async () => {
  const { add, attach, issue, navigation } = family()
  const closed = add("closed", agentOf(sessionId))
  const removed = attach(closed)
  const replaced = attach(add("replaced", forkOf(sessionId)))
  const reused = add("reused", { ...agentOf(sessionId), createdAt })
  attach(reused)
  const { read, routes } = issue()
  navigation.panes = navigation.panes.filter((row) => row !== removed)
  replaced.createdAt = later
  reused.createdAt = later
  attach(add("new", agentOf(sessionId)))
  const original = structuredClone(routes)

  const { children } = await read()
  assert.deepEqual(
    children.map((row) => row.id),
    ["closed", "replaced", "new"]
  )
  assert.ok(children.every((row) => !row.available))
  assert.deepEqual(routes, original)
})

test("a workspace rename is current but a replacement workspace cannot supply a title", async () => {
  const { add, attach, navigation, workspace, issue } = family()
  const child = add("review", agentOf(sessionId))
  const other = { ...workspace, id: "other", mainSessionId: undefined }
  navigation.workspaces.push(other)
  attach(child, other)
  const { read } = issue()

  other.name = "Check the release"
  const { children } = await read()
  assert.equal(children[0].title, "Check the release")
  other.createdAt = later
  other.name = "Unrelated work"
  assert.deepEqual(await read(), empty)
})

test("conflicting ownership cannot turn a rejected link into a loose chat", async () => {
  const { add, attach, issue, navigation } = family()
  const changes = [
    { providerId: "plugin" },
    { paneType: "file" },
    { resourceKind: "terminal" },
    { resourceServerId: "remote" },
    { projectId: "other" },
    { workspaceId: "other" },
    { checkoutId: "other" },
    { metadata: { hidden: true } }
  ]
  for (const [i, change] of changes.entries()) {
    const tab = attach(add("child-" + i, agentOf(sessionId)))
    Object.assign(tab, change)
  }
  const duplicate = attach(add("twice", agentOf(sessionId)))
  navigation.panes.push({ ...duplicate, id: "alias", resourceId: "TWICE" })
  const collision = attach(add("collision", agentOf(sessionId)))
  navigation.panes.push({
    ...collision,
    id: collision.id.toUpperCase(),
    paneType: "terminal",
    resourceKind: "terminal",
    resourceId: "shell"
  })
  add("wrong-main", agentOf(sessionId))
  navigation.workspaces.push({
    ...navigation.workspaces[0],
    id: "claim",
    mainSessionId: "wrong-main"
  })
  assert.deepEqual(await issue().read(), empty)
})

test("a cyclic ancestry suppresses its edges without hiding an independent child", async () => {
  for (const length of [1, 2, 3, 2_000]) {
    const { subject, add, issue } = family()
    let previous = sessionId
    for (let i = 1; i < length; i++) {
      const link = i % 2 === 1 ? agentOf(previous) : forkOf(previous)
      previous = add("loop-" + i, link).id
    }
    Object.assign(subject, agentOf(previous.toUpperCase()))
    add("kept", forkOf(sessionId))
    assert.deepEqual(await issue().read(), {
      children: [{ id: "kept", title: "kept", kind: "fork", status: "", available: false }]
    })
  }
})

test("a raw issued local chat is required before reading navigation", async () => {
  const { context, routes, read, reads } = family().issue()
  routes.set("alias", routes.get(sessionId))
  for (const route of ["unissued", "alias", sessionId.toUpperCase(), "work:" + sessionId, "../id"])
    await assert.rejects(read(route))
  context.info = { ...info, kind: "remote" }
  await assert.rejects(read())
  assert.deepEqual(reads, [])
})

test("a stale or private source, or an incomplete snapshot, cannot disclose relatives", async () => {
  const changes = [
    (nav) => (nav.deleted = []),
    (nav) => (nav.eventCursor = -1),
    (nav) => (nav.truncated = true),
    (nav) => (nav.machineId = "other"),
    (nav) => (nav.sessions.length = 20_000),
    (nav) => nav.panes.push({ ...nav.panes[0], id: "PANE", resourceId: "other" }),
    (nav) => (nav.sessions[0].meta = { hidden: true }),
    (nav) => (nav.sessions[0].createdAt = later),
    (nav) => (nav.sessions[0].serverId = "other"),
    (nav) => nav.sessions.push({ ...nav.sessions[0], id: sessionId.toUpperCase() }),
    (nav) => (nav.workspaces[0].createdAt = later),
    (nav) => (nav.workspaces[0].archivedAt = later),
    (nav) => (nav.workspaces[0].rootDirectory = "/different"),
    (nav) => (nav.projects[0].isBot = true),
    (nav) => (nav.projects[0].locations[0].serverId = "other"),
    (nav) => (nav.checkouts[0].createdAt = later),
    (nav) => (nav.checkouts[0].retiredAt = later),
    (nav) => (nav.panes[0].private = true),
    (nav) => (nav.panes[0].createdAt = later),
    (nav) => (nav.panes = [])
  ]
  for (const change of changes) {
    const { navigation, add, issue } = family()
    add("child", agentOf(sessionId))
    const { read } = issue()
    change(navigation)
    await assert.rejects(read(), /no longer available/)
  }
})

test("revoking the selected route while the read is pending invalidates the result", async () => {
  const { read, routes } = family().issue()
  const pending = read()
  routes.set(sessionId, { ...routes.get(sessionId) })
  await assert.rejects(pending)
})

test("an in-place reassignment cannot change the requested identity mid-read", async () => {
  const { issue, subject, navigation } = family()
  const { context, read, routes } = issue()
  context.get = async () => {
    routes.get(sessionId).createdAt = later
    subject.createdAt = later
    return navigation
  }
  await assert.rejects(read())
})

test("labels exclude paths, credentials and hidden markup without reading fallback fields", async () => {
  const { add, issue } = family()
  const unsafe = ["/private/notes", "token=private", "&lt;codevisor-event&gt;", { text: "secret" }]
  for (const [i, title] of unsafe.entries())
    add("first-" + i, { ...forkOf(sessionId), title, agentSessionId: "private-thread" })

  const { children } = await issue().read()
  assert.deepEqual(
    children.map((row) => row.title),
    ["Chat", "Chat", "Chat", "Chat"]
  )
})

test("the parent and oldest 64 children fit in 64 KiB at maximum ID and title widths", async () => {
  const { add, issue, subject } = family()
  const fields = { title: "界".repeat(500), pendingPlanApproval: true }
  const parent = add("p".repeat(128), fields)
  Object.assign(subject, agentOf(parent.id))
  for (let i = 0; i < 64; i++)
    add(String(i).padStart(128, "a"), { ...agentOf(sessionId), ...fields })
  const first = add("b".repeat(128), { ...agentOf(sessionId), ...fields, createdAt })

  const result = await issue().read()
  assert.equal(result.parent.id, parent.id)
  assert.equal(result.children.length, 64)
  assert.equal(result.children[0].id, first.id)
  assert.equal(result.children.at(-1).title, "界".repeat(256))
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 64 * 1024)
})

test("the composer uses the verified chat snapshot without requesting an inspector refresh", () => {
  const { add, attach, navigation, issue } = family()
  const child = add("design", { ...agentOf(sessionId), ...working, harnessId: "codex" })
  attach(child)
  add("review", { ...forkOf(sessionId), harnessId: "invalid/value" })
  add("hidden", { ...agentOf(sessionId), private: true })
  const { context, reads, routes } = issue()
  const activity = inspectorActivity(context, context.get, undefined, verifyTab)
  const owner = routes.get(sessionId)
  const reply = { route: sessionId, ok: true }
  activity.offer(owner, navigation, chat().detail, reply, projectNavigation(info, navigation))
  assert.deepEqual(reply.family, {
    children: [
      {
        id: "design",
        title: "design",
        kind: "agent",
        status: "working",
        available: true,
        harness: "codex"
      },
      { id: "review", title: "review", kind: "fork", status: "", available: false }
    ]
  })
  assert.deepEqual(reads, [])
})

test("stale and invalid family data never breaks reading the current chat", () => {
  const { add, navigation, issue } = family()
  add("design", agentOf(sessionId))
  const { context, routes } = issue()
  const activity = inspectorActivity(context, context.get, undefined, verifyTab)
  const owner = routes.get(sessionId)
  const fresh = projectNavigation(info, navigation)
  const check = (data, fields) => {
    const reply = { route: sessionId, ok: true, ...fields }
    activity.offer(owner, data, chat().detail, reply, fresh)
    assert.equal(reply.family, undefined)
  }
  check(navigation, { ok: false })
  check(navigation, { route: "other" })
  check({ ...navigation, hasNewer: true })
  check({ ...navigation, private: true })
  routes.set(sessionId, { ...owner })
  check(navigation)
})
