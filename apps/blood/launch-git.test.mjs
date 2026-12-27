import assert from "node:assert/strict"
import { mkdirSync, renameSync } from "node:fs"
import { test } from "node:test"

import { createdAt, fixture, loseReply, serverId, writes } from "./launch-fixture.mjs"
import { duringUpload, fileIds, stagedFiles } from "./prompt-fixture.mjs"

const direct = { run_location: "projectDirectory" }
const worktree = { run_location: "newWorktree" }
const retry = { ...worktree, retry: true }
const setups = "projects/project/worktree-setups"

for (const [selection, request] of Object.entries({
  "an explicit project directory": direct,
  "an omitted run location": {}
})) {
  test(selection + " stays in the project even with a worktree default", async (t) => {
    const f = gitProject(t, { defaultRunLocation: "newWorktree" })
    const reply = await f.start(request)

    assert.equal(reply.delivery, "accepted")
    assert.deepEqual(new Set(f.inspections), new Set([f.path]))
    assert.deepEqual(writes(f), ["workspaces", promptRoute(f)])
    assert.deepEqual(statusReads(f), [])
    const { workspace, session } = f.log[0].body
    assert.equal(workspace.rootDirectory, f.path)
    assert.equal(workspace.name, "Project")
    assert.equal(session.worktreeName, undefined)
    assert.equal(f.routes.get(reply.workspace.home.id).root, f.path)
  })
}

test("an explicit directory launch for scratch uses the newly reserved folder", async (t) => {
  const f = gitProject(t)
  const reply = await f.start({ ...direct, project: "" })

  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(writes(f), ["projects/scratch", "workspaces", promptRoute(f)])
  const scratch = f.nav.projects.find((project) => project.isScratch)
  const folder = scratch.locations[0].folderPath
  assert.deepEqual(new Set(f.inspections), new Set([folder]))
  const { workspace, session } = f.log[1].body
  assert.equal(workspace.projectId, scratch.id)
  assert.equal(workspace.rootDirectory, folder)
  assert.equal(session.worktreeName, undefined)
  assert.equal(f.routes.get(reply.workspace.home.id).root, folder)
})

test("a worktree opens and receives the first prompt in the prepared checkout", async (t) => {
  const f = gitProject(t, { defaultRunLocation: "projectDirectory" })
  f.nav.checkouts.push({ id: "source", path: f.path, projectId: "project", serverId, createdAt })
  const reply = await f.start(worktree)

  assert.equal(reply.delivery, "accepted")
  assert.equal(reply.ticket, f.choice.ticket)
  assert.equal(reply.workspace.project, "Project")
  assert.deepEqual(writes(f), [setups, "workspaces", promptRoute(f)])
  assert.deepEqual(statusReads(f), [])
  const [setup, create, prompt] = f.log
  assert.deepEqual(Object.keys(setup.body), ["id"])
  assert.ok(setup.body.id)
  assert.ok(f.inspections.includes(f.worktree.path))
  const allowed = new Set([f.path, f.worktree.path])
  assert.ok(f.inspections.every((cwd) => allowed.has(cwd)))

  const { workspace, session } = create.body
  assert.equal(workspace.projectId, f.choice.project)
  assert.equal(workspace.name, f.worktree.name)
  assert.equal(workspace.rootDirectory, f.worktree.path)
  assert.equal(session.projectId, f.choice.project)
  assert.equal(session.worktreeName, f.worktree.name)
  assert.equal(session.deferAgentSession, true)
  assert.deepEqual(session.configSelections, { model: "large", effort: "high" })
  const route = f.routes.get(reply.workspace.home.id)
  assert.equal(route.root, f.worktree.path)
  const checkout = f.nav.checkouts.find((row) => row.worktreeId === setup.body.id)
  assert.equal(route.checkout, checkout.id)
  assert.equal(prompt.body.messageId, f.choice.ticket)
  assert.equal(prompt.body.text, f.choice.text)
})

test("forged locations and worktree requests for scratch cannot start any write", async (t) => {
  for (const request of [
    { run_location: null },
    { run_location: "existingWorktree" },
    { run_location: ["newWorktree"] },
    { ...worktree, project: "" }
  ]) {
    const f = gitProject(t)
    const reply = await f.start(request)
    assert.equal(reply.delivery, "blocked", JSON.stringify(request))
    assert.deepEqual(writes(f), [])
  }
})

for (const [condition, offered, current] of [
  ["a project offered without Git", false, true],
  ["a stale Git selection", true, false],
  ["a missing Git probe", true, undefined],
  ["a non-boolean Git probe", true, "true"]
]) {
  test(condition + " cannot start setup or fall back to the project", async (t) => {
    const f = gitProject(t, { git: offered })
    f.nav.projects[0].locations[0].isGitRepository = current

    const reply = await f.start(worktree)
    assert.equal(reply.delivery, "blocked")
    assert.equal(reply.reason, "project")
    assert.deepEqual(writes(f), [])
  })
}

test("losing the local Git location cannot trigger a clone or a launch", async (t) => {
  const f = gitProject(t, { repoKey: "git.example/team/project" })
  f.nav.projects[0].locations[0].serverId = "remote"

  const reply = await f.start(worktree)
  assert.equal(reply.delivery, "blocked")
  assert.equal(reply.reason, "project")
  assert.deepEqual(writes(f), [])
})

test("a failed model check in the worktree blocks workspace creation", async (t) => {
  const f = gitProject(t)
  f.inspect = (cwd, models) => {
    if (cwd === f.worktree?.path) models.harnesses[0].inspectionFailed = true
  }

  const reply = await f.start(worktree)
  assert.equal(reply.delivery, "blocked")
  assert.equal(reply.reason, "model")
  assert.deepEqual(writes(f), [setups])
  assert.ok(f.inspections.includes(f.worktree.path))
})

test("a second click during setup and a receipt replay cannot duplicate the launch", async (t) => {
  const f = gitProject(t)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  f.setup = () => {
    entered.resolve("setup")
    return release.promise
  }

  const flight = f.start(worktree)
  const clicks = []
  try {
    assert.equal(await Promise.race([entered.promise, flight]), "setup")
    assert.deepEqual(writes(f), [setups])
    clicks.push(f.start(worktree), f.start(retry))
  } finally {
    release.resolve()
    await flight
  }

  for (const click of await Promise.all(clicks)) assert.equal(click.ok, false)
  const reply = await flight
  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(await f.start(retry), reply)
  assert.equal((await f.start({ ...direct, retry: true })).ok, false)
  assert.deepEqual(writes(f), [setups, "workspaces", promptRoute(f)])
})

test("only a matching manual retry checks a lost setup reply using the original ID", async (t) => {
  const f = gitProject(t)
  f.setup = loseReply
  const lost = await f.start(worktree)
  assert.equal(lost.delivery, "unknown")
  assert.equal(lost.ticket, f.choice.ticket)
  assert.equal(lost.next, undefined)
  assert.equal(lost.workspace, undefined)
  assert.equal((await f.start(worktree)).ok, false)
  assert.equal((await f.start({ ...retry, ticket: "other" })).ok, false)
  assert.equal((await f.start({ ...direct, retry: true })).ok, false)
  assert.equal((await f.start({ retry: true })).ok, false)
  assert.deepEqual(writes(f), [setups])
  assert.deepEqual(statusReads(f), [])

  const reply = await f.start(retry)
  assert.equal(reply.delivery, "accepted")
  assert.equal(reply.ticket, lost.ticket)
  assert.deepEqual(statusReads(f), [setups + "/" + f.log[0].body.id])
  assert.deepEqual(writes(f), [setups, "workspaces", promptRoute(f)])
  assert.equal(f.log[1].body.workspace.rootDirectory, f.worktree.path)
  assert.equal(f.log[2].body.messageId, lost.ticket)
})

test("a replacement source at the same path cannot inherit an interrupted setup", async (t) => {
  const f = gitProject(t)
  f.setup = loseReply
  assert.equal((await f.start(worktree)).delivery, "unknown")
  replaceFolder(f.path)

  const reply = await f.start(retry)
  assert.equal(reply.delivery, "blocked")
  assert.deepEqual(writes(f), [setups])
  assert.equal(f.routes.size, 0)
})

for (const [folder, path] of [
  ["registered project", (f) => f.path],
  ["prepared checkout", (f) => f.worktree.path]
]) {
  test("replacing the " + folder + " during destination inspection blocks creation", async (t) => {
    const f = gitProject(t)
    f.inspect = (cwd) => {
      if (cwd === f.worktree?.path) replaceFolder(path(f))
    }

    const reply = await f.start(worktree)
    assert.equal(reply.delivery, "blocked")
    assert.equal(reply.reason, "project")
    assert.ok(f.inspections.includes(f.worktree.path))
    assert.deepEqual(writes(f), [setups])
    assert.equal(f.routes.size, 0)
  })
}

test("a lost workspace receipt reopens the same worktree chat without another setup", async (t) => {
  const f = gitProject(t)
  f.create = loseReply
  const lost = await f.start(worktree)
  assert.equal(lost.delivery, "unknown")
  assert.equal(lost.reason, "workspace")
  assert.deepEqual(writes(f), [setups, "workspaces"])

  const reply = await f.start(retry)
  assert.equal(reply.delivery, "accepted")
  assert.equal(reply.workspace.home.id, f.log[1].body.session.id)
  assert.equal(f.routes.get(reply.workspace.home.id).root, f.worktree.path)
  assert.deepEqual(writes(f), [setups, "workspaces", promptRoute(f)])
  assert.equal(f.log[2].body.messageId, lost.ticket)
})

test("a different worktree ID on the same checkout during upload blocks the prompt", async (t) => {
  const files = stagedFiles()
  const f = gitProject(t, { files })
  const start = () => f.start({ ...worktree, files: fileIds })
  const reply = await duringUpload(files, start, () => {
    f.nav.checkouts[0].worktreeId = "replacement"
    f.nav.eventCursor++
  })

  assert.equal(reply.delivery, "blocked")
  assert.equal(reply.workspace.home.id, f.session.id)
  assert.deepEqual(writes(f), [setups, "workspaces"])
})

test("an echoed opening prompt enables a worktree follow-up after receipt loss", async (t) => {
  const f = gitProject(t, { harness: "codex" })
  f.prompt = loseReply
  const reply = await f.start(worktree)
  assert.equal(reply.delivery, "unknown")
  assert.deepEqual(writes(f), [setups, "workspaces", promptRoute(f)])
  const route = f.routes.get(reply.workspace.home.id)
  finishTurn(f, f.log[2].body)
  const { delivery } = f.live
  assert.equal(await delivery.reconcile(route, f.page), f.choice.ticket)

  const ticket = delivery.offer(route, f.nav, f.page)
  assert.ok(ticket)
  assert.notEqual(ticket, f.choice.ticket)
  f.prompt = undefined
  const next = { session: route.id, ticket, text: "Continue here", retry: false }
  assert.equal(await delivery.submit(next), "accepted")
  assert.deepEqual(writes(f), [setups, "workspaces", promptRoute(f), promptRoute(f)])
  assert.equal(f.log[3].body.messageId, ticket)
  assert.equal(f.log[3].body.text, next.text)
})

function gitProject(t, { files, ...options } = {}) {
  return fixture(t, files, { git: true, ...options })
}

function promptRoute(f) {
  return "sessions/" + f.session.id + "/prompt"
}

function statusReads(f) {
  return f.reads.filter((route) => route.includes("worktree-setups"))
}

function replaceFolder(path) {
  renameSync(path, path + "-moved")
  mkdirSync(path)
}

function finishTurn(f, { messageId, text }) {
  f.session.agentSessionId = "native-thread"
  const message = { isGenerating: false, createdAt }
  f.page.conversation = [
    { ...message, id: "question", role: "user", messageId, text },
    { ...message, id: "answer", role: "assistant", text: "Ready" }
  ]
  f.page.items = f.page.conversation.map((row, index) => ({
    ...row,
    sessionId: f.session.id,
    sequence: index + 1,
    updatedAt: createdAt,
    hasDetails: false,
    revision: 1
  }))

  const { configOptions } = f.models.harnesses[0]
  f.page.stateUpdates = [{ sessionUpdate: "config_option_update", configOptions }]
  f.page.eventCursor++
  f.nav.eventCursor++
}
