import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { Inspector } from "./inspector.mjs"
import { liveActions } from "./live.mjs"
import { opening } from "./reader.mjs"
import { projectCatalog, projectNavigation, verifyTab } from "./worktree.mjs"

const serverId = "local"
const createdAt = "2026-02-16T09:00:00Z"
const provider = {
  harness: { id: "local-1", name: "Local", readiness: { state: "ready" } },
  configOptions: [
    { id: "model", category: "model", currentValue: "large", options: [{ value: "large" }] },
    { id: "effort", category: "thought_level", currentValue: "high", options: [{ value: "high" }] }
  ]
}
const models = { harnesses: [provider] }

function present(body) {
  const { id, projectId, workspaceId, title } = body.session
  const owner = { serverId, createdAt, projectId }
  const checkoutId = "checkout"
  const session = {
    ...owner,
    ...body.session,
    cwd: body.workspace.rootDirectory,
    checkoutId,
    sidebarState: "idle",
    agentSessionId: "",
    hasUnreadError: false,
    actionRequired: false,
    pendingPlanApproval: false
  }
  delete session.deferAgentSession
  return {
    workspace: {
      ...owner,
      ...body.workspace,
      name: title,
      defaultCheckoutId: checkoutId,
      isArchived: false,
      mainSessionId: id
    },
    session,
    pane: {
      ...body.pane,
      createdAt,
      providerId: "codevisor",
      paneType: "chat",
      revision: 1,
      checkoutId,
      workspaceId,
      resourceKind: "session",
      resourceId: id
    }
  }
}

function deferred(session) {
  return {
    session,
    items: [],
    conversation: [],
    promptQueue: [],
    hasMore: false,
    hasNewer: false,
    eventCursor: 2,
    pendingPlanApproval: false,
    setupActivities: [],
    stateUpdates: [],
    backgroundTasks: []
  }
}

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-launch-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, "project")
  mkdirSync(path)
  const project = (id, isScratch) => ({
    id,
    createdAt,
    name: "Project",
    isScratch,
    locations: [{ id: "one", createdAt, serverId, projectId: id, folderPath: path }]
  })
  const nav = {
    eventCursor: 36,
    projects: [project("project", false)],
    workspaces: [],
    checkouts: [],
    sessions: [],
    panes: []
  }
  const info = { id: serverId }
  const { routes, ...view } = projectNavigation(info, nav)
  const before = structuredClone(view)
  const inspector = new Inspector(view.workspaces, routes)
  const log = []
  const data = { nav, models: structuredClone(models), log, path, queue: [], view, before }
  async function get(route) {
    if (route === "projects") return nav.projects
    if (route.startsWith("capabilities?")) {
      if (data.inspect) await data.inspect()
      return data.models
    }
    if (route === "navigation") return nav
    if (route === "sessions/" + data.session?.id) return data.page
    if (route === "sessions/" + data.session?.id + "/queue") return data.queue
    throw Error("Unexpected read")
  }
  async function post(route, body) {
    log.push({ route, body: structuredClone(body) })
    if (route === "projects/scratch") {
      const existing = nav.projects.find((p) => p.id === body.id)
      if (existing) return existing
      const scratch = project(body.id, true)
      nav.projects.push(scratch)
      if (data.scratch) await data.scratch()
      return scratch
    }
    if (route === "workspaces") {
      const response = present(body)
      const { workspace, session, pane } = response
      data.session = session
      nav.workspaces = [workspace]
      nav.sessions = [session]
      nav.panes = [pane]
      nav.checkouts = [{ id: "checkout", path, serverId, createdAt, projectId: session.projectId }]
      data.page = deferred(session)
      if (data.create) await data.create(response)
      return response
    }
    if (route === "sessions/" + data.session.id + "/prompt") {
      if (data.prompt) await data.prompt(body)
      return {
        sessionId: data.session.id,
        queueItemId: body.messageId,
        accepted: true,
        delivered: "queued"
      }
    }
    throw Error("Unexpected write")
  }
  const live = liveActions({
    info,
    navigation: nav,
    view,
    routes,
    inspector,
    projectNavigation,
    verifyTab,
    catalog: () => projectCatalog(models),
    get,
    post
  })
  const choice = {
    project: "project",
    harness: "local-1",
    model: "large",
    effort: "high",
    text: "First draft\n🌱",
    ticket: view.launch,
    retry: false
  }
  return Object.assign(data, {
    live,
    choice,
    routes,
    start: (fields) => opening("@launch:" + JSON.stringify({ ...choice, ...fields }), live.start)
  })
}

test("a verified project opens once across duplicate Return and receipt replay", async (t) => {
  const f = fixture(t)
  const gate = Promise.withResolvers()
  f.inspect = () => gate.promise
  const flight = f.start()
  assert.deepEqual(await f.start(), { route: "@launch", ok: false })
  gate.resolve()
  const reply = await flight
  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(await f.start({ retry: true }), reply)
  assert.deepEqual(
    f.log.map((e) => e.route),
    ["workspaces", "sessions/" + f.session.id + "/prompt"]
  )
  assert.equal(reply.workspace.home.id, f.session.id)
  assert.ok(reply.workspace.home.folder.startsWith("tree:"))
  assert.notEqual(reply.next, f.choice.ticket)
  assert.deepEqual(f.log[0].body.session.configSelections, { model: "large", effort: "high" })
  assert.equal(f.log[1].body.messageId, f.choice.ticket)
  assert.equal(f.log[1].body.text, f.choice.text)
  assert.notEqual(f.log[1].body.clientActionId, f.choice.ticket)
})

test("No project creates one scratch project and reuses the complete create body after lost response", async (t) => {
  const f = fixture(t)
  f.create = () => {
    throw Error("unavailable")
  }
  const unknown = await f.start({ project: "" })
  assert.equal(unknown.delivery, "unknown")
  assert.equal((await f.start({ project: "", retry: true, text: "wrong retry" })).ok, false)
  f.create = undefined
  const result = await f.start({ project: "", retry: true })
  assert.equal(result.delivery, "accepted")
  assert.deepEqual(
    f.log.map((e) => e.route),
    ["projects/scratch", "workspaces", "workspaces", "sessions/" + f.session.id + "/prompt"]
  )
  assert.deepEqual(f.log[1], f.log[2])
  assert.equal(f.log[1].body.workspace.projectId, f.log[0].body.id)
})

test("a lost scratch response reuses the same reserved folder", async (t) => {
  const f = fixture(t)
  f.scratch = () => {
    throw Error("response lost")
  }
  assert.equal((await f.start({ project: "" })).delivery, "unknown")
  const result = await f.start({ project: "", retry: true })
  assert.equal(result.delivery, "accepted")
  assert.deepEqual(f.log[0], f.log[1])
  assert.equal(f.nav.projects.filter((p) => p.isScratch).length, 1)
})

test("an uncertain opening prompt is reconciled against the queue without creating a new chat", async (t) => {
  const f = fixture(t)
  f.prompt = ({ messageId, text }) => {
    f.queue.push({ id: messageId, text, sessionId: f.session.id })
    throw Error("missing response")
  }
  const reply = await f.start()
  assert.equal(reply.delivery, "unknown")
  const request = { ...f.choice, session: f.session.id, retry: true }
  assert.equal(await f.live.delivery.submit(request), "accepted")
  assert.equal(f.log.length, 2)
})

test("a manual retry after a failed first POST uses the same action and message IDs", async (t) => {
  const f = fixture(t)
  f.prompt = () => {
    throw Error("not received")
  }
  const reply = await f.start()
  assert.equal(reply.delivery, "unknown")
  f.prompt = undefined
  const request = { ...f.choice, session: f.session.id, retry: true }
  assert.equal(await f.live.delivery.submit(request), "accepted")
  assert.deepEqual(f.log[1], f.log[2])
})

test("preview readers, malformed requests, unknown projects and rejected models cannot write", async (t) => {
  const f = fixture(t)
  assert.equal((await opening("@launch:" + JSON.stringify(f.choice))).ok, false)
  assert.equal((await opening("@launch:invalid", f.live.start)).ok, false)
  assert.equal((await f.start({ ticket: "unknown" })).ok, false)
  const blocked = await f.start({ project: "unknown" })
  assert.equal(blocked.reason, "project")
  const model = await f.start({ ticket: blocked.next, model: "missing" })
  assert.equal(model.reason, "model")
  f.models.harnesses[0].inspectionFailed = true
  assert.equal((await f.start({ ticket: model.next })).reason, "model")
  assert.equal(f.log.length, 0)
})

test("a replaced checkout during inspection prevents workspace creation", async (t) => {
  const f = fixture(t)
  f.inspect = () => {
    renameSync(f.path, f.path + "-moved")
    mkdirSync(f.path)
  }
  assert.equal((await f.start()).reason, "project")
  assert.equal(f.log.length, 0)
})

test("opening refuses to send into a queue changed between workspace creation and delivery", async (t) => {
  const f = fixture(t)
  f.create = ({ session }) =>
    f.queue.push({ id: "another", sessionId: session.id, text: "pending" })
  const reply = await f.start()
  assert.equal(reply.delivery, "blocked")
  assert.ok(reply.workspace)
  assert.equal(f.log.length, 1)
})

test("a provider-specific model field is kept through workspace creation", async (t) => {
  const f = fixture(t)
  f.models.harnesses[0].configOptions[0].id = "provider.model"
  const reply = await f.start()
  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(f.session.configSelections, { "provider.model": "large", effort: "high" })
})
