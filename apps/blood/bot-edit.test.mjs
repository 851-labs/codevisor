import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const patch = "PATCH /v1/bots/fern"

async function sample(t, mode = "interactive") {
  const { bot, register, routes } = botSetup()
  bot.mascot = { color: "sunny", hat: "none", eyewear: "none" }
  const edits = []
  routes[patch] = (request) => {
    edits.push(request)
    Object.assign(bot, request)
    return { status: 200, body: bot }
  }
  const portable = process.platform === "win32"
  const server = await (portable ? localServer : managedServer)(t, { routes })
  register(server.pages)
  const options = {
    nextBotMascot: { color: "sunny" },
    colors: [{ id: "sunny" }, { id: "sky" }],
    hats: [{ id: "none" }, { id: "beanie", swatches: [{ id: "red" }] }],
    eyewear: [{ id: "none" }]
  }
  server.pages.set("/v1/bot-mascots", options)
  let client
  if (portable) client = await worktree(server.root, { live: mode === "interactive" })
  else client = await managedClient(server.home, mode)
  t.after(() => client.close())
  await client.open("@bots")
  const home = await client.open("bot:fern")
  const form = (request) => client.botForm("@bot-form:" + JSON.stringify(request))
  const edit = { op: "edit", id: "fern", scope: home.bot_scope }
  const open = () => form(edit)
  const update = (reply, changes) =>
    form({
      op: "update",
      key: reply.key,
      request: { name: "Fern", look: reply.artwork.look, ...changes }
    })
  return { ...server, form, edit, bot, client, routes, open, update, options, edits }
}

test("renaming the selected bot preserves the home draft identity and does not rewrite the mascot", async (t) => {
  const { requests, open, update, client, edits, edit } = await sample(t)
  assert.equal(client.snapshot.bot_edit, true)
  const reply = await open()
  assert.equal(reply.name, "Fern")
  assert.equal(reply.selected_bot, "fern")
  assert.ok(reply.artwork.portrait)
  assert.equal(reply.artwork.look.color, "sunny")
  assert.ok(requests.every((x) => x.startsWith("GET ")))
  const saved = await update(reply, { name: "  Flora 🌿 " })
  assert.equal(saved.ok, true)
  assert.equal(saved.selected_bot, "fern")
  assert.equal(saved.bots[0].name, "Flora 🌿")
  assert.deepEqual(edits, [{ name: "Flora 🌿" }])
  const current = await client.open("bot:fern")
  assert.equal(current.bot_scope, edit.scope)
  assert.ok(!requests.some((x) => x.includes("capabilities")))
})

test("changing only the appearance sends validated accessories and keeps the name", async (t) => {
  const { open, update, edits, form } = await sample(t)
  const reply = await open()
  const look = { ...reply.artwork.look, color: "sky", hat: "beanie", hat_color: "red" }
  const picture = await form({ op: "look", key: reply.key, part: "portrait", look })
  assert.ok(picture.artwork.portrait)
  assert.equal((await update(reply, { look })).ok, true)
  assert.deepEqual(edits, [
    {
      mascot: {
        color: "sky",
        hat: "beanie",
        hatColor: "red",
        eyewear: "none",
        eyewearColor: "auto"
      }
    }
  ])
})

test("the edit form never accepts creation, changed handles, extra keys, an empty change or unsafe names", async (t) => {
  const { open, edit, form, update, requests } = await sample(t)
  for (const change of [
    { id: "other" },
    { scope: "wrong" },
    { key: "forged" },
    { op: "edit", extra: 1 }
  ])
    assert.equal((await form({ ...edit, ...change })).ok, false)
  const reply = await open()
  assert.equal((await form({ op: "create", key: reply.key, request: {} })).ok, false)
  for (const changes of [
    {},
    { name: " " },
    { name: "secret token=synthetic" },
    { isArchived: true },
    { name: "new", id: "other" }
  ])
    assert.equal((await update(reply, changes)).ok, false)
  await form({ key: reply.key, op: "close" })
  assert.equal((await update(reply, { name: "new" })).ok, false)
  assert.ok(requests.every((x) => x.startsWith("GET ")))
})

for (const change of [
  { name: "Other" },
  { isArchived: true },
  { createdAt: "2026-11-16T12:34:56.000Z" },
  { mascot: { hat: "none", eyewear: "none", color: "sky" } }
])
  test("editing is refused after drift in " + Object.keys(change)[0], async (t) => {
    const { bot, open, update, edits } = await sample(t)
    const reply = await open()
    Object.assign(bot, change)
    assert.equal((await update(reply, { name: "Flora" })).ok, false)
    assert.deepEqual(edits, [])
  })

test("changing the selected home or losing a mascot option cannot patch the bot", async (t) => {
  const { open, update, options, edits, client } = await sample(t)
  const reply = await open()
  options.colors[1].disabled = true
  assert.equal((await update(reply, { look: { ...reply.artwork.look, color: "sky" } })).ok, false)
  await client.open("@bots")
  assert.equal((await update(reply, { name: "Flora" })).ok, false)
  assert.deepEqual(edits, [])
})

test("a lost receipt reconciles the original change once without retrying a write", async (t) => {
  const { open, update, routes, bot, requests } = await sample(t)
  routes[patch] = (request) => {
    Object.assign(bot, request)
    return { disconnect: true }
  }
  const reply = await open()
  const changes = { name: "Flora" }
  assert.equal((await update(reply, changes)).reason, "unconfirmed")
  assert.equal((await update(reply, { name: "Moss" })).ok, false)
  assert.equal((await update(reply, changes)).ok, true)
  assert.equal((await update(reply, changes)).ok, false)
  assert.equal(requests.filter((x) => x === patch).length, 1)
})

test("an unexpected receipt and a missing persisted change stay unconfirmed", async (t) => {
  const { open, update, routes, bot, requests } = await sample(t)
  routes[patch] = () => ({ status: 200, body: { ...bot, id: "foreign", name: "Flora" } })
  const reply = await open()
  for (let i = 0; i < 2; i++)
    assert.equal((await update(reply, { name: "Flora" })).reason, "unconfirmed")
  assert.equal(requests.filter((x) => x === patch).length, 1)
})

test("read-only sessions expose no editing capability", async (t) => {
  const { client, requests } = await sample(t, "read-only")
  assert.equal(client.botForm, undefined)
  assert.equal(client.snapshot.bot_edit, undefined)
  assert.ok(requests.every((x) => x.startsWith("GET ")))
})

const addRoute = "POST /v1/bots/fern/projects"
const removeRoute = "DELETE /v1/bots/fern/projects/project"

async function projectForm(t) {
  const f = await sample(t)
  const { bot, form, open, pages, routes, requests } = f
  const listing = pages.get("/v1/navigation")
  const project = listing.projects[0]
  project.locations[0].isGitRepository = true
  bot.rootPath = f.root + "/bots/fern"
  bot.symbolName = "leaf"
  bot.projects = []
  const checkout = {
    projectId: "project",
    folderName: "site",
    branch: "codevisor/bot-fern",
    path: bot.rootPath + "/site"
  }
  const changes = []
  routes[addRoute] = (body) => {
    changes.push({ add: body })
    bot.projects.push(checkout)
    return { status: 200, body: bot }
  }
  routes[removeRoute] = (body) => {
    changes.push({ remove: body })
    bot.projects = []
    return { status: 200, body: bot }
  }
  const editor = await open()
  const list = () => form({ key: editor.key, op: "projects" })
  const change = (token, op = "add-project") => form({ key: editor.key, op, token })
  const writes = () => requests.filter((line) => !line.startsWith("GET "))
  return { ...f, project, listing, list, editor, checkout, changes, change, writes }
}

test("editing projects checks out the chosen local repository, removes only that checkout and keeps the profile editor open", async (t) => {
  const { list, change, writes, changes, editor, update, root } = await projectForm(t)
  const {
    rows: [row],
    incomplete
  } = (await list()).bot_projects
  assert.equal(incomplete, false)
  assert.deepEqual(row, { name: "Project", folder: root, token: row.token, attached: false })
  assert.deepEqual(writes(), [])
  const added = await change(row.token)
  assert.equal(added.ok, true)
  const saved = added.bot_projects.rows[0]
  assert.equal(saved.attached, true)
  assert.notEqual(saved.token, row.token)
  const removed = await change(saved.token, "remove-project")
  assert.equal(removed.bot_projects.rows[0].attached, false)
  assert.deepEqual(writes(), [addRoute, removeRoute])
  assert.deepEqual(changes, [{ add: { projectId: "project" } }, { remove: undefined }])
  assert.equal((await update(editor, { name: "Juniper" })).ok, true)
})

test("only current editor-issued choices authorize the matching operation once", async (t) => {
  const { list, change, editor, form, writes } = await projectForm(t)
  const old = (await list()).bot_projects.rows[0]
  const row = (await list()).bot_projects.rows[0]
  for (const token of ["project", old.token, undefined])
    assert.equal((await change(token)).ok, false)
  assert.equal((await change(row.token, "remove-project")).ok, false)
  assert.equal(
    (await form({ key: editor.key, op: "add-project", token: row.token, projectId: "other" })).ok,
    false
  )
  assert.deepEqual(writes(), [])
  assert.equal((await change(row.token)).ok, true)
  assert.equal((await change(row.token)).ok, false)
  assert.deepEqual(writes(), [addRoute])
})

for (const [name, drift] of [
  [
    "checkout root",
    (f) => {
      f.bot.rootPath += "-new"
    }
  ],
  [
    "earlier navigation",
    (f) => {
      f.listing.eventCursor--
    }
  ],
  [
    "same path registered again",
    (f) => {
      f.project.locations[0].id = "new"
    }
  ],
  [
    "foreign owner",
    (f) => {
      f.project.machineId = "another"
    }
  ],
  [
    "new base",
    (f) => {
      f.project.worktreeBase = { remote: "upstream", branch: "main" }
    }
  ],
  [
    "externally attached project",
    (f) => {
      f.bot.projects.push(f.checkout)
    }
  ],
  [
    "bot renamed",
    (f) => {
      f.bot.name = "Other"
    }
  ],
  ["bot selection lost", (f) => f.client.open("@bots")]
])
  test("bot project changes refuse " + name, async (t) => {
    const f = await projectForm(t)
    const { token } = (await f.list()).bot_projects.rows[0]
    await drift(f)
    assert.equal((await f.change(token)).ok, false)
    assert.deepEqual(f.writes(), [])
  })

test("a replaced bot checkout cannot be removed by a stale request", async (t) => {
  const { bot, checkout, list, change, writes } = await projectForm(t)
  bot.projects.push(checkout)
  const { token } = (await list()).bot_projects.rows[0]
  checkout.branch = "codevisor/bot-fern-2"
  assert.equal((await change(token, "remove-project")).ok, false)
  assert.deepEqual(writes(), [])
})

test("a missing receipt requires a fresh read and cannot repeat the checkout", async (t) => {
  const { bot, checkout, list, change, routes, writes } = await projectForm(t)
  routes[addRoute] = () => {
    bot.projects.push(checkout)
    return { disconnect: true }
  }
  const { token } = (await list()).bot_projects.rows[0]
  assert.equal((await change(token)).ok, false)
  assert.equal((await change(token)).ok, false)
  assert.equal((await list()).bot_projects.rows[0].attached, true)
  assert.deepEqual(writes(), [addRoute])
})

test("a claimed checkout must appear in the verified bot roster", async (t) => {
  const { bot, checkout, list, change, routes } = await projectForm(t)
  routes[addRoute] = () => ({ status: 200, body: { ...bot, projects: [checkout] } })
  const { token } = (await list()).bot_projects.rows[0]
  assert.equal((await change(token)).ok, false)
})

test("unverifiable checkouts and non-Git folders are omitted without suggesting they can be removed", async (t) => {
  const { bot, checkout, list, project, writes } = await projectForm(t)
  project.locations[0].isGitRepository = false
  bot.projects.push(checkout)
  assert.deepEqual((await list()).bot_projects, { rows: [], incomplete: true })
  checkout.path = bot.rootPath + "/other"
  assert.equal((await list()).ok, false)
  assert.deepEqual(writes(), [])
})

const forkRoute = "POST /v1/bots/fern/fork"

async function forkForm(t) {
  const f = await projectForm(t)
  const { bot, checkout, editor, form, pages, listing, routes } = f
  bot.projects.push(checkout)
  const harness = {
    id: "studio",
    name: "Studio",
    auth: { activeAccountId: "team" },
    readiness: { state: "ready" }
  }
  const engine = {
    id: "engine",
    category: "model",
    currentValue: "large",
    options: [{ value: "large" }]
  }
  pages.set("/v1/capabilities", { harnesses: [{ harness, configOptions: [engine] }] })
  const calls = []
  routes[forkRoute] = (body) => {
    calls.push(body)
    const createdAt = bot.createdAt
    const owner = {
      serverId: "local",
      projectId: "new-project",
      workspaceId: "new-workspace",
      createdAt
    }
    const session = {
      ...owner,
      id: "new-session",
      harnessId: "studio",
      harnessAccountId: "team",
      configSelections: body.configSelections
    }
    const rootPath = f.root + "/bots/new"
    const copy = {
      ...bot,
      ...owner,
      id: body.id,
      name: body.name,
      sessionId: session.id,
      mascot: body.mascot,
      harnessId: "studio",
      rootPath,
      configSelections: body.configSelections,
      projects: [{ ...checkout, path: rootPath + "/site", branch: "codevisor/bot-new" }]
    }
    listing.projects.push({ id: owner.projectId, isBot: true, createdAt })
    listing.workspaces.push({
      ...owner,
      id: owner.workspaceId,
      mainSessionId: session.id,
      isArchived: false
    })
    listing.sessions.push(session)
    pages.get("/v1/bots").push(copy)
    return { status: 201, body: copy }
  }
  const draft = await form({ op: "start-fork", key: editor.key })
  assert.equal(draft.name, "Fern (fork)")
  const { key } = draft
  const poll = async () => {
    while (true) {
      const reply = await form({ op: "poll", key })
      if (!reply.waiting) {
        assert.equal(reply.catalog[0].id, "studio")
        break
      }
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  await poll()
  assert.equal((await form({ op: "select", key, harness: "studio", model: "large" })).waiting, true)
  await poll()
  const request = {
    name: draft.name,
    harness: "studio",
    model: "large",
    effort: "",
    parameters: [],
    look: draft.artwork.look
  }
  const fork = (move_agents) => form({ op: "fork", key, move_agents, request })
  return { ...f, draft, calls, fork, request }
}

for (const transfer of [false, true])
  test(
    "a local fork sends the explicit agent choice " + transfer + " and opens the verified copy",
    async (t) => {
      const { draft, calls, fork, request, writes, form, editor } = await forkForm(t)
      assert.notEqual(draft.key, editor.key)
      assert.equal(draft.selected_bot, "fern")
      assert.equal((await form({ op: "create", key: draft.key, request })).ok, false)
      assert.equal((await fork("true")).ok, false)
      assert.deepEqual(writes(), [])
      const result = await fork(transfer)
      assert.equal(result.selected_bot, draft.key)
      assert.equal(result.bots.find((row) => row.id === draft.key).name, draft.name)
      assert.deepEqual(calls, [
        {
          id: draft.key,
          name: draft.name,
          harnessId: "studio",
          configSelections: { engine: "large" },
          mascot: {
            hat: "none",
            hatColor: "auto",
            eyewear: "none",
            eyewearColor: "auto",
            color: "sunny"
          },
          moveAgents: transfer
        }
      ])
      assert.deepEqual(writes(), [forkRoute])
    }
  )

test("a changed checkout between opening a fork and submission requires a fresh review", async (t) => {
  const { fork, checkout, writes } = await forkForm(t)
  checkout.branch = "codevisor/other"
  assert.equal((await fork(true)).ok, false)
  assert.deepEqual(writes(), [])
})

test("a pre-existing bot with the requested ID is not confirmation of a transfer", async (t) => {
  const { fork, routes, writes } = await forkForm(t)
  const create = routes[forkRoute]
  routes[forkRoute] = (body) => ({ ...create(body), status: 200 })
  assert.equal((await fork(true)).reason, "unconfirmed")
  assert.deepEqual(writes(), [forkRoute])
})

test("a lost bot fork receipt never changes the agent choice or repeats the handoff", async (t) => {
  const { fork, routes, writes } = await forkForm(t)
  const create = routes[forkRoute]
  routes[forkRoute] = (body) => {
    create(body)
    return { disconnect: true }
  }
  assert.equal((await fork(false)).reason, "unconfirmed")
  assert.equal((await fork(true)).ok, false)
  assert.equal((await fork(false)).ok, false)
  assert.deepEqual(writes(), [forkRoute])
})
