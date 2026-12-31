import assert from "node:assert/strict"
import { test } from "node:test"
import { isDeepStrictEqual } from "node:util"

import { botDescendants } from "./bot-descendants.mjs"
import { botSetup } from "./bot-home-fixture.mjs"
import { projectBots } from "./bot-roster.mjs"
import { chat, createdAt, later, sessionId } from "./delivery-fixture.mjs"

const info = { kind: "local", id: "local", machineId: "mac" }

function agentOf(id) {
  return { createdByAgentId: id, createdByAgentMachineId: info.id }
}

function forkOf(id) {
  return { forkedFromAgentId: id, forkedFromAgentMachineId: info.id }
}

function family() {
  const { navigation } = chat()
  const { bot, session: root, register } = botSetup()
  register(new Map([["/v1/navigation", navigation]]))
  root.latestBotMessage = { text: "Bot preview" }
  const owner = projectBots(info, navigation, [bot]).routes.get(bot.id)
  const [lead] = navigation.sessions
  Object.assign(lead, agentOf(root.id))

  function add(id, fields) {
    const session = {
      id,
      title: id,
      serverId: info.id,
      projectId: lead.projectId,
      createdAt,
      ...fields
    }
    navigation.sessions.push(session)
    return session
  }

  const read = () => botDescendants(info, navigation, owner)
  return { navigation, owner, root, lead, add, read }
}

test("a roster route hosts its entire local family across projects, including chats without tabs", () => {
  const { navigation, owner, root, lead, add, read } = family()
  const [project] = navigation.projects
  const helper = add("Helper", { ...agentOf(lead.id.toUpperCase()), title: "  Check\n  prices " })
  const copy = add("copy", { ...forkOf("helper"), createdBy: "user", cwd: "/project" })
  const scratch = { id: "scratch", isScratch: true, createdAt }
  navigation.projects.push(scratch)
  add("research", { ...agentOf(copy.id), projectId: scratch.id })
  add("shared", { ...agentOf(root.id), projectId: root.projectId, workspaceId: root.workspaceId })
  add("neighbor", { projectId: root.projectId, workspaceId: root.workspaceId })
  navigation.sessions = navigation.sessions.toReversed()
  const before = structuredClone({ navigation, owner })

  const rows = read()

  assert.deepEqual(
    new Set(rows.keys()),
    new Set([lead.id, helper.id, copy.id, "research", "shared"])
  )
  assert.equal(rows.get(lead.id).title, "Workspace")
  assert.equal(rows.get("shared").title, "shared")
  assert.equal(rows.get("research").project, scratch)
  const row = rows.get(helper.id)
  assert.equal(row.session, helper)
  assert.equal(row.project, project)
  assert.deepEqual(row, {
    session: helper,
    project,
    parent: lead.id,
    kind: "agent",
    title: "Check prices",
    status: "",
    chain: rows.get(copy.id).chain.slice(0, -1)
  })
  assert.equal(rows.get(copy.id).kind, "fork")
  assert.equal(rows.get(copy.id).parent, helper.id)
  assert.deepEqual(
    rows.get("research").chain.map((step) => step.id),
    [root.id, lead.id, helper.id, copy.id, "research"]
  )
  assert.deepEqual({ navigation, owner }, before)
})

test("a shared agent inherits the bot checkout and loses access with a conflicting home pane", () => {
  const { navigation } = chat("/bots/fern")
  const [project] = navigation.projects
  const [root] = navigation.sessions
  const [pane] = navigation.panes
  project.isBot = true
  root.latestBotMessage = { text: "Private preview" }
  const bot = {
    id: "fern",
    name: "Fern",
    serverId: info.id,
    projectId: project.id,
    workspaceId: root.workspaceId,
    sessionId: root.id,
    isArchived: false,
    createdAt
  }
  const owner = projectBots(info, navigation, [bot]).routes.get(bot.id)
  const agent = {
    id: "shared",
    serverId: info.id,
    projectId: project.id,
    workspaceId: root.workspaceId,
    title: "Plan",
    createdAt: later,
    ...agentOf(root.id)
  }
  navigation.sessions.push(agent)
  const rows = botDescendants(info, navigation, owner)
  const { chain } = rows.get(agent.id)
  assert.deepEqual(
    chain.map((step) => step.checkout),
    [root.checkoutId, root.checkoutId]
  )
  assert.equal(chain[0].cwd, root.cwd)
  assert.equal(chain[1].path, root.cwd)
  assert.equal(rows.get(agent.id).project, project)

  pane.checkoutId = "stale"
  assert.equal(botDescendants(info, navigation, owner).size, 0)
})

test("sparse bot fixtures and project-folder agents need no panes, cursor or checkouts", () => {
  const { navigation, root, add, read } = family()
  delete navigation.panes
  delete navigation.checkouts
  delete navigation.eventCursor
  navigation.projects[1].locations = [
    { serverId: info.id, projectId: root.projectId, folderPath: "/bot" }
  ]
  add("direct", { ...agentOf(root.id), cwd: "/project", createdBy: "agent" })
  assert.deepEqual([...read().keys()], ["direct"])
})

test("a complete creator wins over a fork even when it leads away from the bot", () => {
  const { root, add, read } = family()
  add("both", { ...agentOf(root.id), ...forkOf("other") })
  add("other", {})
  add("outside", { ...agentOf("other"), ...forkOf(root.id) })
  add("remote", { ...agentOf("other"), createdByAgentMachineId: "remote", ...forkOf(root.id) })
  add("copy", { createdByAgentId: "incomplete", ...forkOf(root.id) })
  const rows = read()
  assert.equal(rows.get("both").kind, "agent")
  assert.equal(rows.get("copy").kind, "fork")
  assert.equal(rows.has("outside"), false)
  assert.equal(rows.has("remote"), false)
})

test("titles and attention match the inspector and only active direct agents make a parent wait", () => {
  const { lead, add, read } = family()
  const child = add("worker", {
    ...agentOf(lead.id),
    sidebarState: "inProgress",
    title: "&lt;codevisor-quote>hidden"
  })
  add("copy", { ...forkOf(lead.id), sidebarState: "inProgress" })
  add("hidden", { ...agentOf(lead.id), metadata: { sensitive: true }, sidebarState: "inProgress" })
  add("error", { ...agentOf(child.id), lastTurnFailure: "error", title: "/Users/private/file" })
  lead.lastTurnFailure = "usageLimit"
  const rows = read()
  assert.equal(rows.get(lead.id).status, "waiting")
  assert.equal(rows.get(child.id).status, "working")
  assert.equal(rows.get(child.id).title, "Chat")
  assert.equal(rows.get("error").title, "Chat")
  assert.equal(rows.get("error").status, "failed")
  child.sidebarState = "idle"
  assert.equal(read().get(lead.id).status, "limited")
  Object.assign(lead, { sidebarState: "inProgress", actionRequired: true })
  assert.equal(read().get(lead.id).status, "input")
  lead.actionRequiredKind = "planApproval"
  assert.equal(read().get(lead.id).status, "approval")
  Object.assign(lead, { pendingPlanApproval: true, actionRequired: false })
  assert.equal(read().get(lead.id).status, "approval")
})

test("the inspector uses the workspace title for its implicit home tab", () => {
  const { navigation, lead, read } = family()
  delete navigation.workspaces[0].mainSessionId
  navigation.workspaces[0].name = "  Check release  "
  assert.equal(read().get(lead.id).title, "Check release")
  navigation.workspaces[0].name = "x".repeat(4097)
  assert.equal(read().get(lead.id).title, "Chat")
})

test("a local worktree agent can have a checkout without a workspace", () => {
  const { navigation, root, add, read } = family()
  const cwd = "/trees/feature"
  const checkout = {
    id: "tree",
    serverId: info.id,
    projectId: "project",
    path: cwd,
    worktreeId: "feature-id",
    worktreeName: "feature",
    createdAt
  }
  navigation.checkouts.push(checkout)
  const agent = add("worker", {
    ...agentOf(root.id),
    cwd,
    checkoutId: checkout.id,
    worktreeName: checkout.worktreeName,
    labels: { task: "feature" }
  })
  const original = read().get(agent.id)
  assert.equal(original.session, agent)
  checkout.worktreeId = "replacement"
  assert.notDeepEqual(read().get(agent.id).chain, original.chain)
  checkout.worktreeName = "other"
  assert.equal(read().has(agent.id), false)
})

test("cycles never enter the family, including a cycle through the bot", () => {
  const { root, add, read } = family()
  add("self", agentOf("SELF"))
  add("first", forkOf("second"))
  add("second", agentOf("first"))
  add("tail", agentOf("second"))
  assert.deepEqual([...read().keys()], [sessionId])
  Object.assign(root, forkOf(sessionId))
  assert.equal(read().size, 0)
})

test("partial snapshots, other installations and stale bot homes cannot authorize children", () => {
  const { navigation, owner } = family()
  for (const change of [{ kind: "remote" }, { id: "other" }, { machineId: "other" }])
    assert.equal(botDescendants({ ...info, ...change }, navigation, owner).size, 0)
  for (const change of [
    { state: "archived" },
    { sessionCreated: later },
    { workspaceCreated: later },
    { projectCreated: later },
    { workspace: "other" },
    { project: "other" },
    { session: sessionId }
  ])
    assert.equal(botDescendants(info, navigation, { ...owner, ...change }).size, 0)
  for (const change of [
    { deleted: [] },
    { partial: true },
    { stale: true },
    { hasMore: true },
    { machineId: "other" },
    { eventCursor: -1 },
    { panes: null },
    { checkouts: {} }
  ])
    assert.equal(botDescendants(info, { ...navigation, ...change }, owner).size, 0)
  for (const change of [
    (nav) => (nav.projects[1].isBot = false),
    (nav) => (nav.workspaces[1].mainSessionId = "other"),
    (nav) => (nav.sessions[1].isArchived = true),
    (nav) => nav.sessions.push({ id: owner.session.toUpperCase() })
  ]) {
    const fresh = structuredClone(navigation)
    change(fresh)
    assert.equal(botDescendants(info, fresh, owner).size, 0)
  }
})

test("invalid parent links and private or stale ancestors exclude the whole branch", () => {
  const { root, add, read } = family()
  const invalid = [
    { createdByAgentMachineId: undefined },
    { createdByAgentMachineId: info.machineId },
    { createdByAgentId: "missing" },
    { createdByAgentId: undefined, ...forkOf(root.id), forkedFromAgentMachineId: "other" },
    { serverId: "remote" },
    { machineId: "other" },
    { createdAt: "2026-02-30T12:00:00Z" },
    { isDetached: true, ...forkOf(root.id) },
    { isArchived: true },
    { archivedAt: later },
    { deletedAt: later },
    { stale: true },
    { isBot: true },
    { isSandbox: true },
    { runnerId: "remote" },
    { labels: { "codevisor-sandbox-restore": "remote" } },
    { labels: { "codevisor-restored-agent-session": "restored" } },
    { origin: "imported" },
    { cwd: "../elsewhere" },
    { forkedFromAgentId: {} },
    { latestBotMessage: { text: "Private" } },
    { hidden: true },
    { private: true },
    { _meta: { visibility: "internal" } },
    { metadata: { audience: ["assistant"] } },
    { meta: { isRedacted: true } },
    { projectId: "other-bot" },
    { workspaceId: "missing" },
    { checkoutId: "missing" }
  ]
  invalid.forEach((fields, index) => {
    const parent = add("parent-" + index, { ...agentOf(root.id), ...fields })
    add("leaf-" + index, forkOf(parent.id))
  })
  add("duplicate", agentOf(root.id))
  add("DUPLICATE", { private: true })
  add("orphan", agentOf("duplicate"))
  assert.deepEqual([...read().keys()], [sessionId])
})

test("a conflicting workspace, location, pane or checkout only invalidates its branch", () => {
  const { navigation, owner, add } = family()
  add("leaf", forkOf(sessionId))
  add("sibling", { ...agentOf(owner.session), projectId: owner.project })
  for (const change of [
    (nav) => nav.projects.push({ id: "PROJECT", private: true }),
    (nav) => (nav.projects[0].isBot = true),
    (nav) => (nav.projects[0].locations[0].serverId = "remote"),
    (nav) => nav.projects[0].locations.push({ serverId: "LOCAL" }),
    (nav) => (nav.projects[0].locations[0].isPrivate = true),
    (nav) => (nav.workspaces[0].projectId = owner.project),
    (nav) => (nav.workspaces[0].isArchived = true),
    (nav) => nav.workspaces.push({ id: "second", mainSessionId: sessionId }),
    (nav) => (nav.panes[0].resourceServerId = "remote"),
    (nav) => (nav.panes[0].workspaceId = owner.workspace),
    (nav) => (nav.panes[0].checkoutId = "wrong"),
    (nav) => nav.panes.push({ ...nav.panes[0], id: "other" }),
    (nav) => nav.panes.push({ id: "PANE" }),
    (nav) => nav.checkouts.push({ id: "CHECKOUT" }),
    (nav) => nav.checkouts.push({ ...nav.checkouts[0], id: "same-path" }),
    (nav) => (nav.checkouts[0].retiredAt = later),
    (nav) => (nav.checkouts[0].serverId = "remote"),
    (nav) => (nav.checkouts[0].projectId = owner.project),
    (nav) => (nav.checkouts[0].path = "/different"),
    (nav) => (nav.workspaces[0].rootDirectory = "/different")
  ]) {
    const fresh = structuredClone(navigation)
    change(fresh)
    assert.deepEqual([...botDescendants(info, fresh, owner).keys()], ["sibling"], String(change))
  }
})

test("frozen chain snapshots ignore presentation but capture replacements along the whole path", () => {
  const { navigation, owner, root, lead, add, read } = family()
  const leaf = add("leaf", { ...agentOf(lead.id), cwd: "/project" })
  const { chain } = read().get(leaf.id)
  assert.ok(Object.isFrozen(chain))
  assert.ok(chain.every(Object.isFrozen))
  root.sidebarState = "inProgress"
  lead.actionRequired = true
  navigation.workspaces[0].name = "Renamed"
  leaf.title = "Updated"
  leaf.updatedAt = later
  assert.ok(isDeepStrictEqual(chain, read().get(leaf.id).chain))

  for (const change of [
    (nav) => (nav.sessions[1].cwd = "/bot"),
    (nav) => (nav.sessions[0].createdAt = later),
    (nav) => Object.assign(nav.sessions[0], forkOf("earlier")),
    (nav) => (nav.projects[0].createdAt = later),
    (nav) => (nav.workspaces[0].createdAt = later),
    (nav) => (nav.checkouts[0].createdAt = later),
    (nav) => (nav.sessions[2].checkoutId = "checkout"),
    (nav) => (nav.sessions[2].workspaceId = "workspace"),
    (nav) => (nav.sessions[2].cwd = "/different")
  ]) {
    const fresh = structuredClone(navigation)
    change(fresh)
    const next = botDescendants(info, fresh, owner).get(leaf.id)
    assert.ok(!isDeepStrictEqual(chain, next.chain), String(change))
  }
  leaf.cwd = "/moved"
  assert.equal(chain.at(-1).cwd, "/project")
})
