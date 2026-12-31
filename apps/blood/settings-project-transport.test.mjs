import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { managedServer } from "./mac/managed-fixture.mjs"
import {
  action,
  failure,
  finish,
  line,
  mutations,
  page,
  pipe,
  start
} from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const installed = { skip: process.platform !== "darwin" }
const branch = { ...start("branches"), project: "project" }
const deletion = { ...start("deleteProject"), project: "project" }
const remove = "DELETE /v1/projects/project"
const branches = "/v1/projects/project/git/branches"
const impact = { project: "project", workspaces: ["workspace"] }

async function setup(t, mode = "interactive") {
  const routes = { "GET /v1/storage": () => ({ status: 404, body: {} }) }
  const server = await managedServer(t, { routes })
  const navigation = server.pages.get("/v1/navigation")
  routes["GET /v1/events/cursor"] = () => ({
    status: 200,
    body: { cursor: navigation.eventCursor }
  })
  const project = navigation.projects[0]
  project.repoKey = "git.example/org/site"
  project.locations[0].isGitRepository = true
  const next = { remote: "origin", branch: "next" }
  server.pages.set(branches, [{ ...next, isDefault: false }])
  const folders = { baseFolder: server.root, defaultBaseFolder: server.root }
  server.pages.set("/v1/projects/clone-settings", folders)
  server.pages.set("/v1/fs/list", { path: server.root, entries: [] })
  routes["PUT /v1/projects/clone-settings"] = (body) => {
    assert.deepEqual(body, { baseFolder: "~/src" })
    folders.baseFolder = server.root + "/src"
    return { status: 200, body: folders }
  }
  routes["PATCH /v1/projects/project"] = (body) => {
    assert.deepEqual(body, { worktreeBase: next })
    Object.assign(project, body)
    navigation.eventCursor++
    return { status: 200, body: project }
  }
  routes[remove] = (body) => {
    assert.equal(body, undefined)
    for (const key of ["projects", "workspaces", "sessions", "panes", "checkouts"])
      navigation[key] = []
    navigation.eventCursor++
    return { status: 204 }
  }
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const open = await pipe(t, client.open)
  return { open, routes, server, project, navigation }
}

test(
  "project detail opens its own branch picker and rechecks the branch before a scoped update",
  installed,
  async (t) => {
    const { server, open } = await setup(t)
    const initial = await page(open, branch)
    assert.equal(initial.back, false)
    assert.ok(!server.requests.includes("GET " + branches))
    const fetch = action(initial, "Fetch Branches")
    assert.deepEqual(await open(line({ ...fetch, confirmed: false })), failure)
    assert.ok(!server.requests.includes("GET " + branches))
    const choices = await page(open, fetch)
    assert.deepEqual(mutations(server), [])
    const saved = await page(open, action(choices, "Set Base"))
    assert.match(saved.note, /Saved.*origin\/next/)
    const signal = AbortSignal.timeout(5000)
    let poll
    do {
      await setImmediate(undefined, { signal })
      poll = await open("@sidebar")
    } while (poll.waiting)
    assert.equal(poll.ok, true)
    assert.equal(poll.project_page, undefined)
    const listing = await open("@settings-projects")
    assert.equal(listing.project_rows[0].base_branch, "origin/next")
    assert.deepEqual(mutations(server), ["PATCH /v1/projects/project"])
  }
)

test(
  "clone location expands a tilde from the verified machine and reads back the result",
  installed,
  async (t) => {
    const { server, open } = await setup(t)
    const initial = await page(open, start("clone"))
    const request = action(initial, "Save")
    request.fields[0].value = "~/src"
    const saved = await page(open, request)
    assert.equal(saved.fields[0].value, server.root + "/src")
    assert.equal((await open("@settings-projects")).clone_folder, server.root + "/src")
    assert.deepEqual(mutations(server), ["PUT /v1/projects/clone-settings"])
  }
)

test(
  "deleting a project in a synthetic reader requires its own current confirmation and prunes the list",
  installed,
  async (t) => {
    const { server, open } = await setup(t)
    const initial = await page(open, deletion)
    assert.deepEqual(initial.impact, impact)
    assert.equal(initial.actions[0].destructive, true)
    const request = action(initial, "Delete Project")
    assert.deepEqual(await open(line({ ...request, confirmed: false })), failure)
    assert.deepEqual(await open(line({ ...request, project: "wrong" })), failure)
    assert.deepEqual(mutations(server), [])
    const removed = await page(open, request)
    assert.deepEqual(removed.removal, impact)
    assert.deepEqual(removed.actions, [])
    assert.deepEqual(await open(line(request)), failure)
    assert.deepEqual((await open("@settings-projects")).project_rows, [])
    assert.deepEqual(mutations(server), [remove])
  }
)

test(
  "project changes after launch cannot redirect a new branch or deletion page",
  installed,
  async (t) => {
    const { project, server, open } = await setup(t)
    project.locations[0].folderPath += "/different"
    for (const input of [branch, deletion])
      assert.equal((await finish(open, input)).reason, "unavailable")
    assert.deepEqual(mutations(server), [])
  }
)

test(
  "a stale deletion, lost receipt or mismatched readback cannot publish a removal or be retried",
  installed,
  async (t) => {
    for (const issue of ["changed", "lost", "unchanged"]) {
      const { navigation, open, server, routes } = await setup(t)
      const request = action(await page(open, deletion), "Delete Project")
      if (issue === "changed") navigation.workspaces[0].name = "New"
      routes[remove] = () => (issue === "lost" ? { disconnect: true } : { status: 204 })
      const reply = await finish(open, request)
      assert.equal(reply.reason, "unconfirmed")
      assert.equal(reply.panel, undefined)
      assert.deepEqual(await open(line(request)), failure)
      assert.deepEqual(mutations(server), issue === "changed" ? [] : [remove])
    }
  }
)

test(
  "only a fresh targeted detail can enter a project deletion or scoped branch panel",
  installed,
  async (t) => {
    const { server, open } = await setup(t)
    for (const input of [
      start("deleteProject"),
      { ...deletion, confirmed: true },
      { ...branch, project: "../dir" },
      { ...branch, token: "past" },
      { ...deletion, harness: "codex" },
      { ...start("clone"), project: "project" }
    ]) {
      assert.deepEqual(await open(line(input)), failure)
    }
    assert.equal((await finish(open, { ...deletion, project: "other" })).reason, "unavailable")
    assert.deepEqual(mutations(server), [])
  }
)

test(
  "read-only connections cannot delete projects, fetch branches or change clone folders",
  installed,
  async (t) => {
    const { server, open } = await setup(t, "read-only")
    assert.deepEqual(await open(line(deletion)), failure)
    const detail = await page(open, branch)
    assert.deepEqual(detail.actions, [])
    assert.ok(!server.requests.includes("GET " + branches))
    assert.equal((await finish(open, start("clone"))).ok, false)
    assert.deepEqual(mutations(server), [])
  }
)
