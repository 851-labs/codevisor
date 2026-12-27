import assert from "node:assert/strict"
import { mkdir, rename } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { parseArgs } from "node:util"

import { frameData, frameOptions, frameWorktree } from "./frame.mjs"
import { frameCapabilities } from "./launch-config.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const id = "3c9a4d11-fefc-4ed6-9ef9-a19082478abe"
const project = { id, git: true, worktree: true, name: "Example" }
const flags = (...args) => parseArgs({ options: frameOptions, args }).values

async function sample(t) {
  const f = await localServer(t)
  f.pages.set("/v1/harnesses", [])
  f.pages.set("/v1/updates/run", {})
  const nav = f.pages.get("/v1/navigation")
  const row = nav.projects[0]
  const location = row.locations[0]
  const path = join(f.root, "Git folder")
  await mkdir(path)
  Object.assign(location, { projectId: id, folderPath: path, isGitRepository: true })
  Object.assign(row, { id, defaultRunLocation: "newWorktree" })
  const options = flags("--worktree", "--project", id.toUpperCase(), "--locations")
  const client = await worktree(f.root, frameWorktree(options))
  t.after(() => client.close())
  return { f, row, location, options, client, path }
}

test("a project frame resolves its own Git location without a launch ticket or a write", async (t) => {
  const { f, options, client } = await sample(t)
  const spec = await frameData(options, client.snapshot, assert.fail)
  assert.equal(spec.project, id)
  assert.equal(spec.locations, true)
  const item = spec.navigation.projects.find((p) => p.id === id)
  assert.equal(item.worktree, true)
  assert.equal(spec.navigation.launch, undefined)
  assert.equal(client.start, undefined)
  assert.equal(client.submit, undefined)
  await client.verify()
  assert.deepEqual(f.prompts, [])
})

test("the same project and checked row can be shown in project search", async () => {
  const options = flags("--worktree", "--project", id, "--projects")
  const spec = await frameData(options, { projects: [project] }, assert.fail)
  assert.equal(spec.projects, true)
  assert.equal(spec.project, id)
  assert.equal(spec.locations, undefined)
})

test("frame validation rejects missing, duplicate and conflicting run location options before discovery", async () => {
  const nav = { projects: [project] }
  const base = ["--worktree", "--project", id]
  const invalid = [
    ["--worktree", "--locations"],
    ["--project", id],
    ["--worktree", "--project", "unknown"],
    [...base, "--project", id],
    [...base, "--locations", "--locations"],
    [...base, "--models", "--locations"],
    [...base, "--projects", "--locations"],
    [...base, "--palette"],
    [...base, "--tab", id],
    [...base, "--attachment", "photo.png"],
    [...base, "--opening"],
    [...base, "--sidebar-drawer"],
    [...base, "--info"],
    [...base, "--bots"],
    [...base, "--preview"]
  ]
  for (const args of invalid)
    await assert.rejects(frameData(flags(...args), nav, assert.fail), /--project|--location/)
})

test("a stale or ambiguous local project cannot be replaced with a different checkout", async () => {
  const options = flags("--worktree", "--project", id, "--locations")
  for (const projects of [
    [],
    [{ ...project, git: false }],
    [{ ...project, unavailable: true }],
    [project, { ...project, id: id.toUpperCase() }]
  ]) {
    await assert.rejects(frameData(options, { projects }, assert.fail), /local/)
  }
})

test("publication checks the same registered directory, location and Git eligibility", async (t) => {
  const { client, location, path, row } = await sample(t)
  location.isGitRepository = false
  await assert.rejects(client.verify(), /Git repository/)
  location.isGitRepository = true
  row.defaultRunLocation = "projectDirectory"
  await assert.rejects(client.verify(), /project changed/)
  row.defaultRunLocation = "newWorktree"
  const before = location.id
  location.id = "replacement"
  await assert.rejects(client.verify(), /Project changed/)
  location.id = before
  await client.verify()
  await rename(path, path + "-old")
  await mkdir(path)
  await assert.rejects(client.verify(), /Project changed/)
})

test("model discovery with and without a preset is scoped to the selected project", async () => {
  const cwd = "/Temp/Project + Notes"
  const provider = {
    harness: { id: "code", enabled: true, readiness: { state: "ready" } },
    configOptions: [
      { id: "model", category: "model", currentValue: "big", options: [{ value: "big" }] }
    ]
  }
  const requests = []
  const get = (path) => {
    requests.push(new URLSearchParams(path.split("?")[1]))
    return { harnesses: [provider] }
  }
  const choice = { harness: "code", model: "big" }
  await frameCapabilities(get, {}, cwd)
  await frameCapabilities(get, choice, cwd)
  await frameCapabilities(get, { ...choice, models: true }, cwd)
  assert.deepEqual(
    requests.map((q) => Object.fromEntries(q)),
    [{ cwd }, { cwd, harnessId: "code" }, { cwd }]
  )
})
