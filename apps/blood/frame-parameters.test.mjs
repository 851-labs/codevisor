import assert from "node:assert/strict"
import { test } from "node:test"
import { parseArgs } from "node:util"

import { frameData, frameOptions, selectModel } from "./frame.mjs"

const flags = (...args) => parseArgs({ options: frameOptions, args }).values
const model = ["--harness", "garden", "--model", "sprout"]
const args = ["--worktree", "--parameters", ...model]
const item = (id) => ({ id, name: id.toUpperCase() })
const provider = {
  id: "garden",
  models: [item("flower"), item("sprout")],
  configured: "sprout",
  effort: "medium",
  efforts: [item("medium"), item("high")]
}
const read = async (route) => ({ route, ok: true, catalog: [provider] })

test("a parameter frame selects the real New Chat settings with or without an explicit effort", async () => {
  for (const extra of [[], ["--effort", "high"]]) {
    const frame = await frameData(flags(...args, ...extra), {}, read)
    assert.equal(frame.parameters, true)
    assert.equal(frame.harness, provider.id)
    assert.equal(frame.model, provider.configured)
    assert.equal(frame.effort, extra[1])
    assert.equal(frame.models, undefined)
  }
})

test("project and display controls do not suppress the active parameter picker", async () => {
  const id = "3c9a4d11-fefc-4ed6-9ef9-a19082478abe"
  const nav = { projects: [{ id, name: "garden" }] }
  const frame = await frameData(
    flags(...args, "--project", id, "--hide-sidebar", "--size=420x320", "--dark"),
    nav,
    read
  )
  assert.equal(frame.project, id)
  assert.equal(frame.parameters, true)
  assert.equal(frame.sidebar, false)
  assert.equal(frame.dark, true)
  assert.equal(frame.width, 420)
})

const otherSettings = (parameters) => async (route) => ({
  route,
  ok: true,
  catalog: [{ ...provider, efforts: [], parameters }]
})

test("frames allow other select settings without reasoning and reject empty settings", async () => {
  const speed = {
    field: "speed",
    name: "Speed",
    current: "standard",
    speed: true,
    options: [item("standard"), item("fast")]
  }
  const frame = await frameData(flags(...args), {}, otherSettings([speed]))
  assert.equal(frame.parameters, true)
  await assert.rejects(frameData(flags(...args), {}, otherSettings([])), /No available parameters/)
})

test("parameter conflicts fail before a read", async () => {
  for (const fields of [
    ["--parameters", ...model],
    ["--worktree", "--parameters"],
    ...[
      "--models",
      "--locations",
      "--projects",
      "--parameters",
      "--sidebar-drawer",
      "--harnesses",
      "--bots",
      "--opening",
      "--palette",
      "--tab=id",
      "--attachment=a"
    ].map((key) => [...args, key])
  ]) {
    await assert.rejects(frameData(flags(...fields), {}, assert.fail), /--parameters/)
  }
})

test("an interactive preset resolves model-specific reasoning tiers and retains the other models", async () => {
  const all = { ...provider, configured: "flower", effort: "low", efforts: [item("low")] }
  const first = await read("@models")
  const calls = []
  const open = async (route) => {
    calls.push(route)
    return route === "@models"
      ? { ...first, catalog: [all] }
      : { ...first, route, catalog: [{ ...provider, models: [item("sprout")] }] }
  }
  const options = flags("--worktree", ...model, "--effort", "high")
  const launch = { navigation: {} }
  await selectModel(options, launch, open, { interactive: true })
  assert.deepEqual(calls, [
    "@models",
    '@parameters:{"harness":"garden","model":"sprout","project":""}'
  ])
  assert.equal(launch.effort, "high")
  assert.deepEqual(launch.navigation.catalog, [provider])
  await assert.rejects(
    selectModel({ ...options, effort: "low" }, launch, open, { interactive: true }),
    /reasoning/
  )
})

const wrongModel = async (route) => ({
  route,
  ok: true,
  catalog: [{ ...provider, configured: "flower" }]
})

test("launch never guesses when the scoped lookup is for a different model", async () => {
  const options = flags("--worktree", ...model, "--effort", "high")
  await assert.rejects(
    selectModel(options, {}, wrongModel, { interactive: true }),
    /confirm model settings/
  )
})
