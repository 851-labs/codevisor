import assert from "node:assert/strict"
import test from "node:test"

import { fixture, mac, prepared, choice } from "./machine-reader-fixture.mjs"

const start = { ...choice, kind: "model", field: "", value: "" }
const effort = { ...start, kind: "parameter", value: "high" }
const worktree = { project: choice.project, location: "worktree" }
const project = { project: choice.project, location: "" }
const defaults = (value) => "@defaults:" + JSON.stringify(value)

test(
  "a connected machine remembers its project, worktree, model and effort through a fresh discovery",
  mac,
  async (t) => {
    const f = await fixture(t)
    const first = (await f.join()).machine_page
    assert.deepEqual(first.new_chat_defaults, {
      chosen: false,
      locations: [],
      model: false,
      project: ""
    })
    const relay = await prepared(f.next, first.key)
    for (const value of [project, worktree, start, effort])
      assert.deepEqual(await relay(defaults(value)), { route: "@defaults", ok: true })
    const again = (await f.join()).machine_page
    assert.deepEqual(again.new_chat_defaults, {
      chosen: true,
      model: true,
      project: choice.project,
      locations: [{ project: choice.project, worktree: true }]
    })
    await prepared(f.next, again.key)
    const catalog = await relay("@models")
    assert.deepEqual(catalog.preferred_model, { harness: choice.harness, model: choice.model })
    const picked = await relay("@parameters:" + JSON.stringify(choice))
    assert.equal(picked.preferred_options.effort, "high")
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.data.log, [])
    const saved = JSON.stringify(
      ["model-defaults", "project-defaults"].map((name) => f.context.storage(name)().profile)
    )
    for (const sensitive of [choice.model, choice.harness, effort.value, f.data.path])
      assert(!saved.includes(sensitive))
  }
)

test(
  "a remote project can switch back to no project without losing its location",
  mac,
  async (t) => {
    const f = await fixture(t)
    const { key } = (await f.join()).machine_page
    const save = (value) => f.next("@peer:" + key + ":" + defaults(value))
    assert.equal((await save(worktree)).ok, true)
    assert.equal((await save({ project: "", location: "" })).ok, true)
    const { new_chat_defaults: saved } = (await f.join()).machine_page
    assert.equal(saved.project, "")
    assert.equal(saved.chosen, true)
    assert.deepEqual(saved.locations, [{ project: choice.project, worktree: true }])
    assert.equal((await save({ ...worktree, location: "projectDirectory" })).ok, true)
    const updated = (await f.join()).machine_page.new_chat_defaults
    assert.equal(updated.project, choice.project)
    assert.equal(updated.locations[0].worktree, false)
  }
)

test("only validated remote choices can become defaults", mac, async (t) => {
  const f = await fixture(t)
  const first = (await f.join()).machine_page
  const relay = await prepared(f.next, first.key)
  for (const value of [
    { ...project, project: "other" },
    { ...start, harness: "other" },
    { ...effort, field: "mode" },
    { ...effort, value: "persistent" },
    { ...worktree, project: "" },
    { ...project, location: "bad" }
  ]) {
    assert.equal((await relay(defaults(value))).ok, false)
  }
  assert.deepEqual((await f.join()).machine_page.new_chat_defaults, first.new_chat_defaults)
  assert.deepEqual(f.data.log, [])
})

test("a changed registration with the same project ID loses the saved location", mac, async (t) => {
  const f = await fixture(t)
  const first = (await f.join()).machine_page
  const relay = await prepared(f.next, first.key)
  assert.equal((await relay(defaults(worktree))).ok, true)
  f.data.nav.projects[0].locations[0].id = "changed-registration"
  f.data.nav.eventCursor++
  assert.equal((await relay(defaults(project))).ok, false)
  assert.deepEqual((await f.join()).machine_page.new_chat_defaults, first.new_chat_defaults)
})

test(
  "a switched Cloud account cannot save choices from a previously connected catalog",
  mac,
  async (t) => {
    const f = await fixture(t)
    const first = (await f.join()).machine_page
    const relay = await prepared(f.next, first.key)
    f.account.userId = "changed"
    assert.equal((await relay(defaults(start))).ok, false)
    assert.equal((await relay(defaults(worktree))).ok, false)
    assert.deepEqual(f.context.storage("model-defaults")().profile, {})
    assert.deepEqual(f.context.storage("project-defaults")().profile, {})
  }
)
