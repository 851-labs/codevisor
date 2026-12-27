import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { Inspector } from "./inspector.mjs"
import { liveActions } from "./live.mjs"
import { attachments, duringUpload, fileIds, stagedFiles } from "./prompt-fixture.mjs"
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

function loseReply() {
  throw Error("lost response")
}

function writes(f) {
  return f.log.map((entry) => entry.route)
}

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

function fixture(t, files) {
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
  const inspector = new Inspector(view.workspaces, routes)
  const log = []
  const data = { nav, models: structuredClone(models), log, path, queue: [], snapshots: [] }
  async function get(route) {
    if (route === "projects") return nav.projects
    if (route.startsWith("capabilities?")) {
      if (data.inspect) await data.inspect()
      return data.models
    }
    if (route === "navigation") return structuredClone(data.snapshots.shift() ?? nav)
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
      if (data.failCreate) throw Error("workspace not created")
      const response = present(body)
      const { workspace, session, pane } = response
      data.session = session
      nav.eventCursor++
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
    files,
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
  assert.deepEqual(writes(f), ["workspaces", "sessions/" + f.session.id + "/prompt"])
  assert.equal(reply.workspace.home.id, f.session.id)
  assert.ok(reply.workspace.home.folder.startsWith("tree:"))
  assert.notEqual(reply.next, f.choice.ticket)
  assert.deepEqual(f.log[0].body.session.configSelections, { model: "large", effort: "high" })
  assert.equal(f.log[1].body.messageId, f.choice.ticket)
  assert.equal(f.log[1].body.text, f.choice.text)
  assert.notEqual(f.log[1].body.clientActionId, f.choice.ticket)
})

test("a file-only launch opens one chat across duplicate sends and replays", async (t) => {
  const files = stagedFiles()
  const f = fixture(t, files)
  const request = { files: fileIds, text: "" }
  const start = () => f.start(request)

  const reply = await duringUpload(files, start, async () => {
    assert.deepEqual(await start(), { route: "@launch", ok: false })
    assert.deepEqual(writes(f), ["workspaces"])
  })

  assert.equal(reply.delivery, "accepted")
  assert.equal(reply.workspace.home.title, "New session")
  assert.equal(reply.workspace.name, "New session")
  assert.equal(f.log[0].body.pane.title, "New session")
  assert.equal(f.log[0].body.session.title, "New session")
  assert.equal(f.log[1].body.text, "")
  assert.equal(f.log[1].body.messageId, f.choice.ticket)
  assert.deepEqual(f.log[1].body.attachments, attachments)

  files.valid = () => false
  assert.deepEqual(await f.start({ ...request, retry: true }), reply)
  assert.equal((await f.start({ ...request, files: fileIds.toReversed() })).ok, false)
  assert.deepEqual(files.uploads, [fileIds])
  assert.equal(f.log.length, 2)
})

test("a missing upload service or missing staged file prevents scratch creation", async (t) => {
  for (const service of [undefined, stagedFiles()]) {
    const f = fixture(t, service)
    const files = [fileIds[0], attachments[1].fileId]
    assert.equal((await f.start({ project: "", files })).delivery, "blocked")
    assert.deepEqual(f.log, [])
  }
})

test("unmatched retries and malformed file prompts cannot create a chat", async (t) => {
  const files = stagedFiles()
  const f = fixture(t, files)
  assert.deepEqual(await f.start({ retry: true, files: fileIds }), { route: "@launch", ok: false })
  let ticket = f.choice.ticket
  for (const prompt of [
    { text: "", files: [] },
    { text: " \t\n", files: fileIds },
    { files: [fileIds[0], fileIds[0]] },
    { files: fileIds, attachments }
  ]) {
    const reply = await f.start({ ticket, project: "", ...prompt })
    assert.equal(reply.delivery, "blocked")
    ticket = reply.next
  }
  assert.deepEqual(f.log, [])
  assert.deepEqual(files.uploads, [])
})

test("files removed during model inspection prevent the workspace write", async (t) => {
  const files = stagedFiles()
  const f = fixture(t, files)
  f.inspect = () => {
    files.valid = () => false
  }
  assert.equal((await f.start({ files: fileIds })).delivery, "blocked")
  assert.deepEqual(f.log, [])
  assert.deepEqual(files.uploads, [])
})

test("a lost workspace reply preserves the ticket and ordered files", async (t) => {
  const files = stagedFiles()
  const f = fixture(t, files)
  f.create = loseReply
  const request = { ...f.choice, files: [...fileIds] }
  const lost = await f.live.start(request)
  assert.equal(lost.delivery, "unknown")
  assert.equal(lost.reason, "workspace")
  assert.equal(lost.next, undefined)
  request.files.splice(0, fileIds.length, ...fileIds.toReversed())
  const retry = { ...request, retry: true }
  assert.equal((await f.live.start(retry)).ok, false)
  assert.equal((await f.start({ retry: true })).ok, false)

  f.create = undefined
  const valid = files.valid
  files.valid = () => false
  assert.equal((await f.start({ retry: true, files: fileIds })).delivery, "unknown")
  assert.equal(f.log.length, 1)
  files.valid = valid
  const reply = await f.start({ retry: true, files: fileIds })
  assert.equal(reply.delivery, "accepted")
  assert.equal(reply.workspace.home.id, f.log[0].body.session.id)
  assert.deepEqual(await f.start({ retry: true, files: fileIds }), reply)
  assert.deepEqual(writes(f), ["workspaces", "sessions/" + f.session.id + "/prompt"])
  assert.equal(f.log[1].body.messageId, f.choice.ticket)
  assert.equal(f.log[1].body.text, f.choice.text)
  assert.deepEqual(f.log[1].body.attachments, attachments)
  assert.deepEqual(files.uploads, [fileIds])
})

for (const [change, interrupt] of [
  ["closing the chat", (f) => f.routes.delete(f.session.id)],
  ["a pending approval", (f) => Object.assign(f.page, { pendingPlanApproval: true })],
  ["a different harness account", (f) => Object.assign(f.session, { harnessAccountId: "other" })]
]) {
  test(change + " during upload blocks the first prompt", async (t) => {
    const files = stagedFiles()
    const f = fixture(t, files)
    const start = () => f.start({ files: fileIds })
    const reply = await duringUpload(files, start, () => interrupt(f))
    assert.equal(reply.delivery, "blocked")
    assert.equal(reply.workspace.home.id, f.session.id)
    assert.deepEqual(files.uploads, [fileIds])
    assert.deepEqual(writes(f), ["workspaces"])
  })
}

test("first prompt retry in the chat keeps the files and action ID", async (t) => {
  const files = stagedFiles()
  const f = fixture(t, files)
  f.prompt = loseReply
  const reply = await f.start({ files: fileIds })
  assert.equal(reply.delivery, "unknown")
  f.prompt = undefined
  const retry = { ...f.choice, session: f.session.id, files: fileIds, retry: true }
  assert.equal(await f.live.delivery.submit({ ...retry, files: fileIds.toReversed() }), "blocked")
  assert.equal(await f.live.delivery.submit(retry), "accepted")
  assert.equal(f.log.length, 3)
  assert.deepEqual(f.log[1].body.attachments, attachments)
  assert.deepEqual(f.log[1], f.log[2])
  assert.deepEqual(files.uploads, [fileIds])
})

test("recovery reopens the original scratch chat without another creation", async (t) => {
  const f = fixture(t)
  f.create = loseReply
  const unknown = await f.start({ project: "" })
  assert.equal(unknown.delivery, "unknown")
  assert.equal((await f.start({ project: "", retry: true, text: "wrong retry" })).ok, false)
  f.create = undefined
  const result = await f.start({ project: "", retry: true })
  assert.equal(result.delivery, "accepted")
  const prompt = "sessions/" + f.session.id + "/prompt"
  assert.deepEqual(writes(f), ["projects/scratch", "workspaces", prompt])
  assert.equal(result.workspace.id, f.log[1].body.workspace.id)
  assert.equal(f.log[1].body.workspace.projectId, f.log[0].body.id)
})

test("only fresh, complete absence lets a failed creation retry the original body", async (t) => {
  const f = fixture(t)
  f.nav.checkouts.push({ id: "checkout", path: f.path, serverId, createdAt, projectId: "project" })
  f.failCreate = true
  const lost = await f.start()
  assert.equal(lost.delivery, "unknown")
  f.failCreate = false
  for (const change of [{ eventCursor: f.nav.eventCursor - 1 }, { panes: undefined }]) {
    f.snapshots.push({ ...f.nav, ...change })
    assert.deepEqual(await f.start({ retry: true }), lost)
    assert.equal(f.log.length, 1)
  }

  const reply = await f.start({ retry: true })
  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(f.log[1], f.log[0])
  assert.equal(f.log[2].body.messageId, f.choice.ticket)
})

for (const [key, change] of Object.entries({
  panes: { revision: 2 },
  checkouts: { createdAt: "2026-02-17T09:00:00Z" },
  workspaces: { createdAt: "2026-02-17T09:00:00Z" },
  sessions: { harnessAccountId: "another" }
})) {
  test("changed " + key + " block recovery before registration or upload", async (t) => {
    const files = stagedFiles()
    const f = fixture(t, files)
    f.create = loseReply
    assert.equal((await f.start({ files: fileIds })).delivery, "unknown")
    f.snapshots.push(structuredClone(f.nav))
    f.nav.eventCursor++
    Object.assign(f.nav[key][0], change)
    const retry = { retry: true, files: fileIds }
    const result = await f.start(retry)
    assert.equal(result.delivery, "blocked")
    assert.equal(result.reason, "workspace")
    assert.ok(result.next)
    assert.equal(result.workspace, undefined)
    assert.deepEqual(await f.start(retry), result)
    assert.equal(f.routes.size, 0)
    assert.deepEqual(writes(f), ["workspaces"])
    assert.deepEqual(files.uploads, [])
  })
}

test("a lost scratch response reuses the same reserved folder", async (t) => {
  const f = fixture(t)
  f.scratch = loseReply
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
  f.prompt = loseReply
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

test("new and recovered chats refuse to send into a changed queue", async (t) => {
  for (const retry of [false, true]) {
    const f = fixture(t)
    f.create = ({ session }) => {
      f.queue.push({ id: "another", sessionId: session.id, text: "pending" })
      if (retry) loseReply()
    }
    if (retry) assert.equal((await f.start()).delivery, "unknown")
    const reply = await f.start({ retry })
    assert.equal(reply.delivery, "blocked")
    assert.equal(reply.workspace.home.id, f.session.id)
    assert.deepEqual(writes(f), ["workspaces"])
  }
})

test("a confirmed creation waits for navigation to reflect the write", async (t) => {
  const f = fixture(t)
  const before = structuredClone(f.nav)
  f.create = () => f.snapshots.push(before)
  const stale = await f.start()
  assert.equal(stale.delivery, "unknown")
  assert.equal(stale.next, undefined)
  assert.equal((await f.start({ retry: true })).delivery, "accepted")
  assert.deepEqual(writes(f), ["workspaces", "sessions/" + f.session.id + "/prompt"])
})

test("a provider-specific model field is kept through workspace creation", async (t) => {
  const f = fixture(t)
  f.models.harnesses[0].configOptions[0].id = "provider.model"
  const reply = await f.start()
  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(f.session.configSelections, { "provider.model": "large", effort: "high" })
})
