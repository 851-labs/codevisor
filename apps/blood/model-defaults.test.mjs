import assert from "node:assert/strict"
import { test } from "node:test"

import { projectCatalog } from "./model-catalog.mjs"
import { modelDefaults } from "./model-defaults.mjs"

const local = { kind: "local", id: "test-server", machineId: "test-machine" }
const selected = { harness: "studio", model: "Lab/A+b&x=#1" }
const model = { ...selected, project: "", kind: "model", field: "", value: "" }
const high = { ...model, project: "private-project", kind: "parameter", value: "high" }
const fast = { ...high, field: "tier", value: "fast" }
const auth = { activeAccountId: "private-account" }
const level = select("budget", "thought_level", "low", "high", "persistent")
const speed = select("tier", "speed", "standard", "fast")
const style = select("style", "model_config", "brief", "fine / 詳細")
const fastPick = { field: "tier", value: "fast" }

function select(id, category, currentValue, ...others) {
  const options = [currentValue, ...others].map((value) => ({ value }))
  return { id, category, currentValue, options }
}

function provider({
  id = selected.harness,
  configured = selected.model,
  models = [selected.model, "small"],
  settings = [level, speed, style],
  auth: authentication
} = {}) {
  const harness = {
    id,
    auth: authentication,
    name: "Private provider",
    readiness: { state: "ready" }
  }
  const options = models.map((value) => ({ value, name: "Private model" }))
  return {
    harness,
    configOptions: [{ id: "model", currentValue: configured, options }, ...settings]
  }
}

function catalog(defaults, settings) {
  return defaults.project({ harnesses: [provider(settings)] })
}

function fixture() {
  const state = { text: "{}", saves: 0 }
  function storage(name) {
    assert.equal(name, "model-defaults")
    return () => {
      const profile = JSON.parse(state.text)
      function save() {
        if (state.fail) throw new Error("Profile changed")
        state.text = JSON.stringify(profile)
        state.saves++
      }
      return { profile, save }
    }
  }
  const open = (options = {}) => modelDefaults({ storage, info: { ...local }, ...options })
  return { open, state }
}

test("projection keeps verified accounts private to individual providers and instances", () => {
  const { open, state } = fixture()
  const defaults = open()
  const active = { accounts: [{ id: auth.activeAccountId, isActive: true }] }
  const ambiguous = { ...active, activeAccountId: "other-account" }
  const capabilities = {
    harnesses: [
      provider({ auth: active }),
      provider({ id: "anonymous" }),
      provider({ id: "ambiguous", auth: ambiguous })
    ]
  }
  const { project, matches } = defaults
  const result = project(capabilities)
  assert.deepEqual(result, projectCatalog(capabilities))
  assert.doesNotMatch(JSON.stringify(result), /private-account|other-account/)
  const [verified, anonymous, invalid] = result
  assert.equal(matches(verified, auth.activeAccountId), true)
  assert.equal(matches(verified, undefined), false)
  assert.equal(matches(verified, "PRIVATE-ACCOUNT"), false)
  assert.equal(matches(anonymous, undefined), true)
  assert.equal(matches(anonymous, null), false)
  assert.equal(matches(invalid, undefined), false)
  assert.equal(matches(invalid, ambiguous.activeAccountId), false)
  assert.equal(matches({ ...anonymous }, undefined), false)
  assert.equal(open().matches(verified, auth.activeAccountId), false)
  assert.equal(defaults.change({ ...model, harness: invalid.id }, result), false)
  assert.equal(state.saves, 0)
})

test("a global choice restores the exact offered model even when another model is configured", () => {
  const { open, state } = fixture()
  const defaults = open()
  const capabilities = {
    harnesses: [provider({ id: "other" }), provider({ auth, configured: "small" })]
  }
  const global = defaults.project(capabilities)
  assert.equal(defaults.available, false)
  assert.equal(defaults.preferred(global), undefined)
  assert.equal(state.saves, 0)
  assert.equal(defaults.change(model, global), true)
  assert.equal(defaults.available, true)
  assert.deepEqual(defaults.preferred(global), selected)

  const reopened = open()
  const fresh = reopened.project(capabilities)
  assert.equal(reopened.available, true)
  assert.deepEqual(reopened.preferred(fresh), selected)
  assert.equal(reopened.options(catalog(reopened, { auth })[0]), undefined)
  assert.equal(reopened.preferred(global), undefined)
  assert.equal(reopened.preferred([...fresh, fresh[1]]), undefined)
  assert.equal(reopened.preferred(catalog(reopened)), undefined)
  assert.equal(reopened.preferred(catalog(reopened, { auth, models: ["small"] })), undefined)
  assert.deepEqual(reopened.preferred(fresh), selected)
  assert.equal(state.saves, 1)
})

test("parameter picks select the model and merge only explicit choices across readers", () => {
  const { open, state } = fixture()
  const first = open()
  const second = open()
  const scoped = catalog(first, { auth })
  assert.equal(first.change(high, scoped), true)
  assert.deepEqual(first.preferred(scoped), selected)
  assert.deepEqual(first.options(scoped[0]), { effort: "high", picks: [] })
  assert.equal(second.change(fast, catalog(second, { auth })), true)
  assert.equal(first.change({ ...high, value: "low" }, scoped), true)
  assert.deepEqual(first.options(scoped[0]), { effort: "low", picks: [fastPick] })

  const fresh = open()
  const [current] = catalog(fresh, { auth })
  assert.deepEqual(fresh.options(current), { effort: "low", picks: [fastPick] })
  assert.equal(fresh.options(scoped[0]), undefined)
  assert.equal(fresh.options({ ...current }), undefined)
  assert.doesNotMatch(state.text, /private|test-server|test-machine/i)
  assert.equal(state.saves, 3)
})

test("options stay with their exact model, harness and verified account", () => {
  const { open } = fixture()
  const defaults = open()
  const original = catalog(defaults)
  assert.equal(defaults.change(fast, original), true)
  const invalid = catalog(defaults, { auth: { accounts: "invalid" } })
  assert.equal(defaults.preferred(invalid), undefined)
  assert.equal(defaults.options(invalid[0]), undefined)

  for (const settings of [
    { configured: "small" },
    { id: "other" },
    { auth },
    { auth: { activeAccountId: "another-account" } }
  ]) {
    const scoped = catalog(defaults, settings)
    const [current] = scoped
    assert.equal(defaults.options(current), undefined)
    const target = { harness: current.id, model: current.configured }
    assert.equal(defaults.change({ ...high, ...target }, scoped), true)
    assert.deepEqual(defaults.preferred(scoped), target)
    assert.deepEqual(defaults.options(current), { effort: "high", picks: [] })
    assert.deepEqual(defaults.options(original[0]), { effort: "", picks: [fastPick] })
  }

  const fresh = open()
  const anonymous = catalog(fresh)
  assert.equal(fresh.preferred(anonymous), undefined)
  assert.equal(fresh.change(model, anonymous), true)
  assert.deepEqual(fresh.preferred(anonymous), selected)
  assert.deepEqual(fresh.options(anonymous[0]), { effort: "", picks: [fastPick] })
  assert.equal(fresh.options(catalog(fresh, { configured: "missing" })[0]), undefined)
})

test("withdrawn choices are filtered without rewriting, migrating or forgetting them", () => {
  const { open, state } = fixture()
  const defaults = open()
  const full = catalog(defaults)
  assert.equal(defaults.change(high, full), true)
  assert.equal(defaults.change(fast, full), true)
  const renamed = { ...speed, id: "renamed" }
  const reduced = catalog(defaults, { settings: [level, renamed, style] })
  assert.deepEqual(defaults.options(reduced[0]), { effort: "high", picks: [] })
  const low = select("budget", "thought_level", "low")
  const restricted = catalog(defaults, { settings: [low, style] })
  assert.deepEqual(defaults.options(restricted[0]), { effort: "", picks: [] })
  assert.equal(state.saves, 2)

  const pick = { field: "style", value: "fine / 詳細" }
  assert.equal(defaults.change({ ...high, ...pick }, restricted), true)
  const fresh = open()
  assert.deepEqual(fresh.options(catalog(fresh)[0]), { effort: "high", picks: [fastPick, pick] })
})

test("each local server and machine has its own selection and stale readers cannot write", () => {
  const { open, state } = fixture()
  const info = { ...local }
  const first = open({ info })
  const scoped = catalog(first)
  assert.equal(first.change(high, scoped), true)

  for (const change of [{ id: "other" }, { machineId: "other" }]) {
    const other = open({ info: { ...local, ...change } })
    const global = catalog(other)
    assert.equal(other.available, false)
    assert.equal(other.preferred(global), undefined)
    assert.equal(other.options(global[0]), undefined)
    assert.equal(other.change({ ...model, model: "small" }, global), true)
  }
  const fresh = open()
  assert.deepEqual(fresh.preferred(catalog(fresh)), selected)

  info.machineId = "other"
  assert.equal(first.available, false)
  assert.equal(first.change(fast, scoped), false)
  for (const change of [{ kind: "remote" }, { id: "" }, { machineId: "../test" }]) {
    const invalid = open({ info: { ...local, ...change } })
    assert.equal(invalid.available, false)
    assert.equal(invalid.change(model, catalog(invalid)), false)
  }
  assert.equal(state.saves, 3)
})

test("only exact strings and unique offers from this instance can change the selection", () => {
  const { open, state } = fixture()
  const defaults = open()
  const scoped = catalog(defaults)
  const inherited = Object.create(model)
  Object.assign(inherited, { ...model, extra: "hidden" })
  delete inherited.project
  for (const choice of [
    null,
    JSON.stringify(model),
    [],
    inherited,
    { ...model, extra: "payload" },
    { ...model, project: 1 },
    { ...model, project: "../project" },
    { ...model, kind: "other" },
    { ...model, field: "tier" },
    { ...model, value: "high" },
    { ...model, harness: "STUDIO" },
    { ...model, model: "not-offered" },
    { ...high, model: "small" },
    { ...high, value: "" },
    { ...high, value: "HIGH" },
    { ...high, field: "budget" },
    { ...fast, value: "high" },
    { ...fast, field: "missing" }
  ])
    assert.equal(defaults.change(choice, scoped), false)

  for (const invalid of [
    null,
    {},
    [],
    [...scoped, ...scoped],
    structuredClone(scoped),
    catalog(open()),
    catalog(defaults, { models: [selected.model, selected.model, "small"] }),
    catalog(defaults, { auth: { accounts: "invalid" } })
  ])
    assert.equal(defaults.change(model, invalid), false)

  const multi = [...scoped, ...catalog(defaults, { id: "other" })]
  assert.equal(defaults.change(high, multi), false)
  assert.equal(defaults.available, false)
  assert.equal(state.saves, 0)
  assert.equal(defaults.change(model, multi), true)
})

test("mode and persistent settings never displace explicit preferences", () => {
  const { open, state } = fixture()
  const defaults = open()
  const settings = [
    level,
    select("mode", "model_config", "default", "plan"),
    select("behavior", "mode", "default", "plan"),
    select("persistent", "model_config", "off", "on"),
    select("style", "model_config", "brief", "persistent")
  ]
  const scoped = catalog(defaults, { settings })
  assert.equal(defaults.change(high, scoped), true)
  for (const pick of [
    { field: "mode", value: "plan" },
    { field: "behavior", value: "plan" },
    { field: "persistent", value: "on" },
    { field: "style", value: "persistent" },
    { field: "", value: "persistent" }
  ])
    assert.equal(defaults.change({ ...high, ...pick }, scoped), false)
  assert.equal(state.saves, 1)
  assert.deepEqual(defaults.options(scoped[0]), { effort: "high", picks: [] })
})

function fail() {
  throw new Error("Unavailable")
}

test("storage failures leave account verification and the last successful choice intact", () => {
  const { open, state } = fixture()
  for (const storage of [fail, () => fail]) {
    const defaults = open({ storage })
    const scoped = catalog(defaults, { auth })
    assert.equal(defaults.matches(scoped[0], auth.activeAccountId), true)
    assert.equal(defaults.available, false)
    assert.equal(defaults.change(high, scoped), false)
  }

  const defaults = open()
  const scoped = catalog(defaults)
  assert.equal(defaults.change(high, scoped), true)
  state.fail = true
  assert.equal(defaults.change(fast, scoped), false)
  assert.equal(defaults.change({ ...model, model: "small" }, scoped), false)
  assert.deepEqual(defaults.preferred(scoped), selected)
  assert.deepEqual(defaults.options(scoped[0]), { effort: "high", picks: [] })
  assert.equal(state.saves, 1)
})

test("a malformed profile is never consumed or overwritten", () => {
  const { open, state } = fixture()
  const defaults = open()
  const scoped = catalog(defaults)
  assert.equal(defaults.change(high, scoped), true)
  const valid = JSON.parse(state.text)
  const [key] = Object.keys(valid)
  const entry = valid[key]
  for (const invalid of [
    "null",
    "[]",
    "{",
    JSON.stringify({ ...valid, payload: "private" }),
    JSON.stringify({ [key]: { ...entry, last: "raw-account" } }),
    JSON.stringify({ [key]: { ...entry, options: { [entry.last]: { speed: "fast" } } } })
  ]) {
    state.text = invalid
    const reopened = open()
    assert.equal(reopened.available, false)
    assert.equal(reopened.change(high, catalog(reopened)), false)
    assert.equal(defaults.change(fast, scoped), false)
    assert.equal(state.text, invalid)
  }
  assert.equal(state.saves, 1)
})

test("the profile budget rejects oversized reads and additions without displacing earlier choices", () => {
  const { open, state } = fixture()
  const defaults = open()
  assert.equal(defaults.change(high, catalog(defaults)), true)
  const profile = JSON.parse(state.text)
  const [{ last, options }] = Object.values(profile)
  const limit = 64 * 1024
  const remaining = limit - Buffer.byteLength(state.text) - 1
  const bytesPerModel = Buffer.byteLength(JSON.stringify(options)) - 1
  for (let i = 1; i * bytesPerModel < remaining; i++)
    options[i.toString(16).padStart(64, "0")] = options[last]

  state.text = JSON.stringify(profile)
  assert.ok(Buffer.byteLength(state.text) + 1 < limit)
  const full = open()
  const first = catalog(full)
  const small = catalog(full, { configured: "small" })
  assert.equal(full.change({ ...high, model: "small" }, small), false)
  assert.equal(state.saves, 1)
  assert.deepEqual(full.preferred(first), selected)
  assert.deepEqual(full.options(first[0]), { effort: "high", picks: [] })
  assert.equal(full.change({ ...high, value: "low" }, first), true)
  assert.ok(Buffer.byteLength(state.text) + 1 < limit)

  options["f".repeat(64)] = options[last]
  state.text = JSON.stringify(profile)
  assert.ok(Buffer.byteLength(state.text) + 1 >= limit)
  assert.equal(open().available, false)
  assert.equal(full.change(high, first), false)
  assert.equal(state.saves, 2)
})
