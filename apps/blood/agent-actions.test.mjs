import assert from "node:assert/strict"
import { test } from "node:test"

import { agentActions } from "./agent-actions.mjs"
import { chat, createdAt, later, sessionId } from "./delivery-fixture.mjs"

const id = "child"
const key = "issued"
const ticket = { source: sessionId, id, key }
const rename = { ...ticket, op: "rename", name: "  Review α  " }
const archive = { ...ticket, op: "archive", confirmed: true }
const renamed = { ok: true, agent_id: id, agent_name: "Review α" }
const archived = { ok: true, agent_id: id, agent_archived: true }
const failure = { ok: false }

function fixture() {
  const { navigation } = chat()
  const session = {
    id,
    createdAt,
    projectId: "project",
    serverId: "local",
    origin: "codevisor",
    harnessId: "codex",
    createdByAgentId: sessionId,
    createdByAgentMachineId: "local",
    title: "Original"
  }
  navigation.sessions.push(session)
  const project = navigation.projects[0]
  const inspections = []
  const requests = []
  const reads = []
  const steps = {}

  async function inspect(...args) {
    inspections.push(args)
    if (inspections.length === 2) await steps.revalidate?.()
    return { session, project }
  }

  async function get(path) {
    reads.push(path)
    if (requests.length) steps.readback?.()
    return structuredClone(navigation)
  }

  async function write(method, path, body, verify) {
    await steps.before?.()
    if (!steps.skip) await verify()
    requests.push({ method, path, body })
    if (steps.respond) return steps.respond()

    navigation.eventCursor++
    if (method === "PATCH") {
      session.title = body.title
      return structuredClone(session)
    }
    Object.assign(session, { isArchived: true, archivedAt: later })
    return { agentId: id, archived: true }
  }

  const action = agentActions({ get, write, inspect })
  return { action, navigation, project, session, inspections, requests, reads, steps }
}

test("rename sends the trimmed title with explicit intent and confirms the navigation session", async () => {
  const { action, inspections, requests, reads, steps, session } = fixture()
  steps.revalidate = () => {
    session.sidebarState = "inProgress"
  }
  assert.deepEqual(await action(rename), renamed)
  assert.deepEqual(inspections, [
    [sessionId, id, key],
    [sessionId, id, key]
  ])
  assert.deepEqual(requests, [
    { method: "PATCH", path: "sessions/child", body: { title: "Review α", titleIntent: "rename" } }
  ])
  assert.deepEqual(reads, ["navigation", "navigation"])
})

test("keeping a generated title still sends explicit rename intent", async () => {
  const { action, session, requests } = fixture()
  session.title = "Review α"
  assert.deepEqual(await action(rename), renamed)
  assert.deepEqual(requests[0].body, { title: "Review α", titleIntent: "rename" })
})

test("confirmed archive uses the client route without caller identity and checks retained history", async () => {
  const { action, inspections, requests, reads, session } = fixture()
  assert.deepEqual(await action(archive), archived)
  assert.deepEqual(inspections, [
    [sessionId, id, key],
    [sessionId, id, key]
  ])
  assert.deepEqual(requests, [{ method: "POST", path: "agents/child/archive", body: {} }])
  assert.deepEqual(reads, ["navigation", "navigation"])
  assert.equal(session.isArchived, true)
})

test("only explicit operations with complete tickets reach inspection", async () => {
  const { action, inspections, requests } = fixture()
  for (const input of [
    null,
    { ...rename, op: "create" },
    { ...rename, path: "sessions/other" },
    { ...rename, source: "CHILD" },
    { ...rename, id: "../other" },
    { ...rename, id: "other%2farchive" },
    { ...rename, key: "" },
    { ...rename, source: undefined },
    { ...rename, confirmed: true },
    { ...ticket, op: "archive" },
    { ...archive, confirmed: false },
    { ...archive, confirmed: "true" },
    { ...archive, name: "New" }
  ]) {
    assert.deepEqual(await action(input), failure)
  }
  assert.deepEqual(inspections, [])
  assert.deepEqual(requests, [])
})

test("unsafe names never reach the transport or the response", async () => {
  const { action, requests } = fixture()
  for (const name of [
    null,
    1,
    "  ",
    "a".repeat(257),
    "a\nb",
    "a\u202eb",
    "\ud800",
    "<codevisor-quote>",
    "&lt;codevisor-quote>",
    "/private/folder",
    "api_key=example",
    "Bearer example",
    "sk-synthetic",
    "ghp_example",
    "ｔｏｋｅｎ＝example"
  ]) {
    assert.deepEqual(await action({ ...rename, name }), failure)
  }
  assert.deepEqual(requests, [])
})

test("rejects ineligible targets before asking the writer to run", async () => {
  for (const fields of [
    { id: "CHILD" },
    { workspaceId: "workspace" },
    { isBot: true },
    { botId: "bot" },
    { latestBotMessage: {} },
    { isArchived: true },
    { archivedAt: later },
    { isDetached: true },
    { metadata: { hidden: true } },
    { _meta: { isSensitive: true } },
    { projectId: "other" }
  ]) {
    const { action, session, inspections, requests } = fixture()
    Object.assign(session, fields)
    assert.deepEqual(await action(rename), failure)
    assert.equal(inspections.length, 1)
    assert.deepEqual(requests, [])
  }
})

test("preflight rejects changes even when inspect reuses the original objects", async () => {
  for (const change of [
    ({ session }) => (session.createdAt = later),
    ({ session }) => (session.serverId = "remote"),
    ({ session }) => (session.title = "Changed elsewhere"),
    ({ session }) => (session.createdByAgentId = "other"),
    ({ session }) => (session.checkoutId = "other"),
    ({ session }) => (session.workspaceId = "workspace"),
    ({ session }) => (session.isBot = true),
    ({ project }) => (project.isBot = true),
    ({ project }) => (project.createdAt = later),
    ({ project }) => (project.locations[0].folderPath = "/another"),
    () => {
      throw new Error("Ticket expired")
    }
  ]) {
    const state = fixture()
    state.steps.revalidate = () => change(state)
    assert.deepEqual(await state.action(archive), failure)
    assert.equal(state.inspections.length, 2)
    assert.deepEqual(state.requests, [])
  }
})

test("a concurrent call cannot race the same agent and input edits cannot redirect preflight", async () => {
  const { action, requests, inspections } = fixture()
  const input = { ...rename }
  const saving = action(input)
  Object.assign(input, { id: "other", source: "another", key: "stale", name: "Changed" })
  assert.deepEqual(await action(archive), failure)
  assert.deepEqual(await saving, renamed)
  assert.deepEqual(inspections[1], [sessionId, id, key])
  assert.equal(requests.length, 1)
  assert.deepEqual(await action(archive), archived)
})

test("archive blocks an indirect workspace cascade but follows the server's detach boundary", async () => {
  const { action, navigation, session, requests } = fixture()
  const child = { ...session, id: "nested", createdByAgentId: "CHILD" }
  const owned = { ...child, id: "owned", createdByAgentId: "nested", workspaceId: "workspace" }
  navigation.sessions.push(child, owned)
  assert.deepEqual(await action(archive), failure)
  assert.deepEqual(requests, [])
  child.isDetached = true
  assert.deepEqual(await action(archive), archived)
})

test("archive refuses an owned conversation in a bot project even without a workspace", async () => {
  const { action, navigation, session, project, requests } = fixture()
  navigation.projects.push({ ...project, id: "automation", isBot: true })
  navigation.sessions.push({
    ...session,
    id: "nested",
    createdByAgentId: id,
    projectId: "automation"
  })
  assert.deepEqual(await action(archive), failure)
  assert.deepEqual(requests, [])
})

test("a missing reader or rejected ticket prevents entering the writer", async () => {
  const { session, project } = fixture()
  const requests = []
  const write = (...args) => requests.push(args)
  const withoutReader = agentActions({ inspect: () => ({ session, project }), write })
  const expired = agentActions({ inspect: () => undefined, get: () => ({}), write })
  assert.deepEqual(await withoutReader(rename), failure)
  assert.deepEqual(await expired(archive), failure)
  assert.deepEqual(requests, [])
})

test("neither operation dispatches for a conflicting workspace or pane claim", async () => {
  for (const change of [
    (listing) => (listing.workspaces[0].mainSessionId = "CHILD"),
    (listing) => (listing.panes[0].resourceId = id)
  ]) {
    const { action, navigation, steps, requests } = fixture()
    steps.before = () => change(navigation)
    assert.deepEqual(await action(rename), failure)
    assert.deepEqual(await action(archive), failure)
    assert.deepEqual(requests, [])
  }
})

test("a matching readback cannot rescue a wrong, deferred or unverified receipt", async () => {
  for (const reply of [
    { agentId: "another", archived: true },
    { agentId: id, archived: false },
    { agentId: id, archived: true, scheduled: true },
    undefined
  ]) {
    const { action, session, steps } = fixture()
    steps.respond = () => {
      session.isArchived = true
      return reply
    }
    assert.deepEqual(await action(archive), failure)
  }

  for (const change of [{ id: "other" }, { title: "Wrong" }, { createdAt: later }]) {
    const { action, session, steps } = fixture()
    steps.respond = () => {
      session.title = "Review α"
      return { ...session, ...change }
    }
    assert.deepEqual(await action(rename), failure)
  }

  const { action, steps } = fixture()
  steps.skip = true
  assert.deepEqual(await action(rename), failure)
})

test("receipt alone cannot prove persistence in missing, stale or ambiguous navigation", async () => {
  for (const change of [
    ({ navigation }) => navigation.sessions.pop(),
    ({ navigation, session }) => navigation.sessions.push({ ...session, id: "CHILD" }),
    ({ navigation, project }) => navigation.projects.push({ ...project }),
    ({ navigation }) => (navigation.partial = true),
    ({ navigation }) => (navigation.eventCursor = 0),
    ({ session }) => (session.createdAt = later),
    ({ session }) => (session.createdByAgentMachineId = "other"),
    ({ session }) => (session.workspaceId = "workspace"),
    ({ project }) => (project.isBot = true),
    () => {
      throw new Error("Read failed")
    }
  ]) {
    const state = fixture()
    state.steps.readback = () => change(state)
    assert.deepEqual(await state.action(rename), failure)
    assert.equal(state.requests.length, 1)
  }
})

test("a successful reply with no persisted change fails for both operations", async () => {
  const { action, steps, session } = fixture()
  steps.respond = () => ({ ...session, title: "Review α" })
  assert.deepEqual(await action(rename), failure)
  steps.respond = () => ({ agentId: id, archived: true })
  assert.deepEqual(await action(archive), failure)
})

test("transport errors remain private and release the pending operation", async () => {
  const { action, steps, requests } = fixture()
  steps.respond = () => {
    throw new Error("Sensitive response detail")
  }
  assert.deepEqual(await action(rename), failure)
  assert.equal(requests.length, 1)
  delete steps.respond
  assert.deepEqual(await action(rename), renamed)
})
