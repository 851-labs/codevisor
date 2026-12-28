import assert from "node:assert/strict"
import { mkdir, rename } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { createdAt } from "./delivery-fixture.mjs"
import { selectModel } from "./frame.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const id = "dc4d4bbc-c6a4-4a04-a9bc-b6904ebbde40"
const model = { id: "model", category: "model", currentValue: "fast", options: [{ value: "fast" }] }
const harness = { id: "main", enabled: true, readiness: { state: "ready" } }

async function server(t, { live = true, mode = "success" } = {}) {
  const posts = []
  const attempts = []
  const setup = "/v1/projects/" + id + "/worktree-setups"
  const routes = {
    "POST /v1/projects": (body, { navigation, info }) => {
      posts.push(body)
      if (mode === "uncertain" || mode === "moved") {
        if (mode === "moved") info.machineId = "another"
        return { disconnect: true }
      }
      navigation.eventCursor++
      navigation.projects.push(row)
      if (mode === "lost") return { disconnect: true }
      return { status: 201, body: row }
    },
    ["POST " + setup]: ({ id: worktreeId }) => {
      attempts.push(worktreeId)
      return { status: 202, body: { worktreeId, state: "failed", message: "Controlled failure" } }
    }
  }
  const f = await localServer(t, { routes })
  const folderPath = join(f.root, "Oak project 🪴")
  await mkdir(folderPath)
  const row = {
    id,
    createdAt,
    name: "Oak project 🪴",
    origin: "codevisor",
    locations: [
      {
        projectId: id,
        folderPath,
        serverId: "local",
        createdAt,
        id: "oak-place",
        isGitRepository: true
      }
    ]
  }
  const nav = f.pages.get("/v1/navigation")
  f.pages.set("/v1/projects", nav.projects)
  f.pages.set("/v1/capabilities", { harnesses: [{ harness, configOptions: [model] }] })
  if (live) f.pages.set("/v1/projects/recommendations", [])
  const client = await worktree(f.root, { live })
  t.after(() => client.close())
  const send = (request) => client.addProject("@add-project:" + JSON.stringify(request))
  const open = await send({ op: "open" })
  assert.deepEqual(open.folders, [])
  const key = open.key
  const pick = await send({ op: "choose", key, path: folderPath })
  assert.deepEqual(pick.folders, [{ name: row.name, path: folderPath, key: pick.chosen }])
  assert.equal(posts.length, 0)
  const add = () => send({ op: "add", key, folder: pick.chosen })
  return { f, client, add, posts, folderPath, attempts, nav, row }
}

test("the verified read-only reader checks a folder without requesting recent projects or posting", async (t) => {
  const { client, posts, add } = await server(t, { live: false })
  assert.equal(client.snapshot.project_access, true)
  assert.equal(client.snapshot.can_add_project, undefined)
  assert.equal((await add()).ok, false)
  assert.deepEqual(posts, [])
})

test("one confirmed project updates favorites, project discovery and the launcher's destination in place", async (t) => {
  const { client, add, posts, folderPath, attempts, f } = await server(t)
  const ticket = client.snapshot.launch
  assert.equal(client.snapshot.can_add_project, true)
  await selectModel(
    { worktree: true, harness: "main", model: "fast" },
    { navigation: client.snapshot },
    client.open
  )
  const result = await add()
  assert.equal(result.ok, true)
  const page = result.project_page
  assert.equal(page.selected, id)
  assert.equal(page.projects.find((p) => p.id === id).git, true)
  assert.equal(JSON.stringify(page).includes(folderPath), false)
  assert.deepEqual(posts, [{ folderPath }])
  const changed = await client.star("@project-star:" + JSON.stringify({ id, favorite: true }))
  assert.equal(changed.ok, true)
  assert.deepEqual(changed.project_stars, [id])
  const reply = await client.start({
    project: id,
    run_location: "newWorktree",
    model: "fast",
    harness: "main",
    effort: "",
    text: "Local fixture",
    ticket,
    retry: false
  })
  assert.equal(reply.reason, "worktree")
  assert.equal(reply.delivery, "blocked")
  assert.equal(attempts.length, 1)
  assert.equal(f.prompts.length, 0)
})

test("server registration can be confirmed on navigation after a lost HTTP response", async (t) => {
  const { add, posts } = await server(t, { mode: "lost" })
  assert.equal((await add()).project_page.selected, id)
  assert.equal(posts.length, 1)
})

test("an uncertain registration remains check-only and can recover a delayed navigation entry", async (t) => {
  const { add, posts, nav, row } = await server(t, { mode: "uncertain" })
  assert.equal((await add()).reason, "unconfirmed")
  assert.equal((await add()).reason, "unconfirmed")
  nav.projects.push(row)
  nav.eventCursor++
  assert.equal((await add()).project_page.selected, id)
  assert.equal(posts.length, 1)
})

test("a folder replaced before Add never reaches the server", async (t) => {
  const { add, posts, folderPath } = await server(t)
  await rename(folderPath, folderPath + "-old")
  await mkdir(folderPath)
  assert.equal((await add()).ok, false)
  assert.deepEqual(posts, [])
})

test("a machine replacement during registration never installs its catalog", async (t) => {
  const { add, posts, nav, row } = await server(t, { mode: "moved" })
  assert.equal((await add()).reason, "unconfirmed")
  nav.projects.push(row)
  nav.eventCursor++
  const reply = await add()
  assert.equal(reply.ok, false)
  assert.equal(reply.project_page, undefined)
  assert.equal(posts.length, 1)
})

test("a stale navigation before Add cannot submit a registration", async (t) => {
  const { add, posts, nav } = await server(t)
  nav.eventCursor--
  const result = await add()
  assert.deepEqual(posts, [])
  assert.equal(result.ok, false)
})
