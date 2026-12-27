import assert from "node:assert/strict"
import { mkdirSync, renameSync } from "node:fs"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { fixture } from "./launch-fixture.mjs"
import { projectCatalog } from "./model-catalog.mjs"
import { modelScope, offeredParameters } from "./model-scope.mjs"

const choice = { harness: "local-1", model: "lite", project: "" }
const route = (fields = {}) => "@parameters:" + JSON.stringify({ ...choice, ...fields })
const values = (...options) => options.map((value) => ({ name: value.toUpperCase(), value }))
const speed = {
  id: "rate",
  name: "Speed",
  category: "speed",
  currentValue: "standard",
  options: values("standard", "fast")
}
const pick = { field: "rate", value: "fast" }

function page(model = "large") {
  const harness = { id: choice.harness, readiness: { state: "ready" } }
  const configOptions = [
    {
      id: "provider.model",
      category: "model",
      currentValue: model,
      options: values("large", "lite")
    },
    { id: "effort", category: "thought_level", currentValue: "low", options: values("low", "high") }
  ]
  if (model === "lite") configOptions.push(speed)
  return { harnesses: [{ harness, configOptions }] }
}

const catalog = projectCatalog(page())

function scope(get) {
  return modelScope({ get, projects: [] })
}

test("one read resolves the active model, then a scoped read verifies its own choices", async () => {
  const reads = []
  const state = scope(async (path) => {
    reads.push(path)
    return page(reads.length === 1 ? "large" : "lite")
  })
  const id = route()
  assert.equal(state.open(id, catalog).waiting, true)
  assert.equal(state.catalog(choice, catalog), undefined)
  await setImmediate()
  assert.deepEqual(reads, [
    "capabilities?harnessId=local-1",
    "capabilities?harnessId=local-1&config.provider.model=lite"
  ])
  const expected = projectCatalog(page("lite"))
  assert.deepEqual(state.open(id, catalog), { route: id, ok: true, catalog: expected })
  assert.deepEqual(state.catalog(choice, catalog), expected)
  assert.equal(state.catalog({ ...choice, project: "other" }, catalog), catalog)
  assert.equal(state.catalog({ ...choice, model: "large" }, catalog), catalog)
  assert.equal(state.catalog({ ...choice, harness: "other" }, catalog), catalog)
  assert.equal(state.open(id, catalog).ok, true)
  assert.equal(reads.length, 2)
})

test("a superseded capability response cannot replace a second selection", async () => {
  const first = Promise.withResolvers()
  let reads = 0
  const state = scope(async () => (++reads === 1 ? first.promise : page()))
  const second = { ...choice, model: "large" }
  state.open(route(), catalog)
  state.open(route(second), catalog)
  await setImmediate()
  const response = state.open(route(second), catalog)
  assert.deepEqual(response.catalog, catalog)
  first.resolve(page("lite"))
  await setImmediate()
  assert.deepEqual(state.open(route(second), catalog), response)
  assert.equal(state.catalog(choice, catalog), catalog)
  assert.equal(reads, 2)
})

test("a harness refresh invalidates an unfinished request, and failed inspections can retry", async () => {
  const early = Promise.withResolvers()
  let calls = 0
  const state = scope(async () => {
    calls++
    if (calls === 1) return early.promise
    if (calls === 2) throw new Error("temporarily unavailable")
    return page("lite")
  })
  const id = route()
  state.open(id, catalog)
  state.refresh()
  early.resolve(page("lite"))
  await setImmediate()
  assert.equal(state.open(id, catalog).waiting, true)
  await setImmediate()
  assert.deepEqual(state.open(id, catalog), { route: id, ok: false })
  assert.equal(state.open(id, catalog).waiting, true)
  await setImmediate()
  assert.deepEqual(state.open(id, catalog).catalog, projectCatalog(page("lite")))
  assert.equal(calls, 3)
})

test("only an offered model can trigger inspection, and the view cannot select a path", () => {
  const state = scope(assert.fail)
  for (const id of [
    "@models",
    "@parameters:null",
    route({ model: "absent" }),
    route({ harness: "other" }),
    route({ cwd: "/tmp" }),
    route({ project: "../x" }),
    route({ project: null })
  ])
    assert.throws(() => state.open(id, catalog))
  assert.throws(() => state.open(route(), [...catalog, ...catalog]))
})

test("model-specific options require an unchanged registered local project directory", async (t) => {
  const f = fixture(t)
  const calls = []
  const state = modelScope({
    info: { id: "local" },
    projects: [{ id: "project" }],
    navigation: structuredClone(f.nav),
    async get(path) {
      calls.push(path)
      if (path === "navigation") return f.nav
      const url = new URL(path, "http://local.test")
      assert.equal(url.searchParams.get("cwd"), f.path)
      renameSync(f.path, f.path + "-old")
      mkdirSync(f.path)
      return page("lite")
    }
  })
  const id = route({ project: "project" })
  state.open(id, catalog)
  await setImmediate()
  assert.deepEqual(state.open(id, catalog), { route: id, ok: false })
  assert.equal(calls.length, 3)
})

test("admission requires a unique displayed parameter value", () => {
  const provider = projectCatalog(page("lite"))[0]
  assert.ok(offeredParameters(provider, [pick]))
  assert.ok(offeredParameters(provider, []))
  for (const args of [
    null,
    {},
    [null],
    [pick, pick],
    [{ ...pick, field: "mode" }],
    [{ ...pick, value: "missing" }],
    [{ ...pick, silent: true }]
  ])
    assert.equal(offeredParameters(provider, args), false)
  assert.equal(offeredParameters(catalog[0], [pick]), false)
})

test("launch sends the chosen setting by field ID and does not rewrite the harness defaults", async (t) => {
  const f = fixture(t, undefined, { parameters: [speed] })
  let inspect = 0
  f.inspect = (_cwd, models) => {
    if (++inspect === 2) models.harnesses[0].configOptions[2].currentValue = "fast"
  }
  const result = await f.start({ parameters: [pick] })
  assert.equal(result.delivery, "accepted")
  assert.deepEqual(f.log[0].body.session.configSelections, {
    model: "large",
    effort: "high",
    rate: "fast"
  })
  assert.equal(f.models.harnesses[0].configOptions[2].currentValue, "standard")
  assert.equal(f.log.length, 2)
})

test("settings injected outside the picker fail before any launch action", async (t) => {
  const f = fixture(t)
  const result = await f.start({ parameters: [pick] })
  assert.equal(result.delivery, "blocked")
  assert.equal(result.reason, "model")
  assert.deepEqual(f.log, [])
  assert.deepEqual(f.inspections, [])
})
