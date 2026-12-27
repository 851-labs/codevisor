import assert from "node:assert/strict"
import { test } from "node:test"

import { resolveConfiguration } from "./launch-config.mjs"

const source = "/projects/A + B"
const worktree = "/trees/feature & fixes?#"
const choice = { harness: "studio", model: "large", effort: "" }
const fast = { field: "tier", value: "fast" }
const brief = { field: "style", value: "brief" }

function field(id, category, currentValue, ...values) {
  const options = values.map((value) => ({ value, name: value }))
  return { id, name: id, category, currentValue, options }
}

function model(current = "large") {
  return field("engine", "model", current, "small", "large")
}

function effort(current = "high") {
  return field("budget", "thought_level", current, "low", "high")
}

function speed(current = "standard") {
  return field("tier", "speed", current, "standard", "fast")
}

function style(current = "full") {
  return field("style", "model_config", current, "full", "brief")
}

function row(...configOptions) {
  const harness = {
    id: "studio",
    readiness: { state: "ready" },
    auth: { activeAccountId: "team" }
  }
  return { harness, configOptions }
}

function discovery(...rows) {
  const requests = []
  async function get(route) {
    const [resource, search] = route.split("?")
    assert.equal(resource, "capabilities")
    requests.push([...new URLSearchParams(search)])
    assert.ok(rows.length, "Unexpected capabilities request")
    return { harnesses: [rows.shift()] }
  }
  return { get, requests }
}

function initial(cwd) {
  return [
    ["cwd", cwd],
    ["harnessId", "studio"]
  ]
}

test("queries use the selected model's menu order and grouped values", async () => {
  const extra = { field: "a+b&c=?", value: "fine / 詳細 + & #" }
  const last = field(extra.field, "provider", "normal", "normal", extra.value)
  last.name = "Zebra"
  last.options = [{ group: "detail", name: "Detail", options: last.options }]
  const first = { ...field("z", undefined, "off", "on", "off"), name: "Alpha", type: "select" }
  const on = { ...first, currentValue: "on" }
  const unchosen = field("notes", "model_config", "auto", "auto", "on")
  const small = row(model("small"), field("old-tier", "speed", "slow", "slow"))
  const large = (level, tier, format, toggle = first, detail = last) =>
    row(model(), detail, toggle, style(format), unchosen, speed(tier), effort(level))
  const { get, requests } = discovery(
    small,
    large("low", "standard", "full"),
    large("high", "standard", "full"),
    large("high", "fast", "full"),
    large("high", "fast", "brief", on),
    large("high", "fast", "brief", on, { ...last, currentValue: extra.value })
  )

  const parameters = [extra, { field: "z", value: "on" }, brief, fast]
  const result = await resolveConfiguration(get, source, { ...choice, effort: "high", parameters })
  assert.deepEqual(result, {
    config: {
      engine: "large",
      budget: "high",
      tier: "fast",
      style: "brief",
      z: "on",
      "a+b&c=?": extra.value
    },
    modelField: "engine",
    account: "team"
  })

  const selected = [...initial(source), ["config.engine", "large"]]
  const thinking = [...selected, ["config.budget", "high"]]
  const quick = [...thinking, ["config.tier", "fast"]]
  const short = [...quick, ["config.style", "brief"]]
  assert.deepEqual(requests, [
    initial(source),
    selected,
    thinking,
    quick,
    short,
    [...short, ["config.z", "on"], ["config.a+b&c=?", extra.value]]
  ])
})

test("an empty list omits defaults and explicit current picks need no refetch", async () => {
  const legacy = field("reasoning_effort", undefined, "high", "low", "high")
  const catalog = row(model(), legacy, speed("fast"), style())
  const { get, requests } = discovery(catalog, catalog)

  const empty = await resolveConfiguration(get, source, { ...choice, parameters: [] })
  assert.deepEqual(empty.config, { engine: "large" })
  const selected = { ...choice, effort: "high", parameters: [fast] }
  const result = await resolveConfiguration(get, source, selected)
  assert.deepEqual(result.config, { engine: "large", reasoning_effort: "high", tier: "fast" })
  assert.deepEqual(requests, [initial(source), initial(source)])
})

test("a new worktree rechecks the same explicit pick against its own defaults", async () => {
  const selected = { ...choice, parameters: [fast] }
  const { get, requests } = discovery(
    row(model(), speed("fast"), effort()),
    row(model(), speed(), effort("low")),
    row(model(), speed("fast"), effort("low"))
  )

  const expected = {
    config: { engine: "large", tier: "fast" },
    modelField: "engine",
    account: "team"
  }
  assert.deepEqual(await resolveConfiguration(get, source, selected), expected)
  assert.deepEqual(await resolveConfiguration(get, worktree, selected), expected)
  assert.deepEqual(requests, [
    initial(source),
    initial(worktree),
    [...initial(worktree), ["config.engine", "large"], ["config.tier", "fast"]]
  ])
})

test("a worktree cannot inherit a field missing from its selected model", async () => {
  const selected = { ...choice, parameters: [fast] }
  const { get, requests } = discovery(
    row(model(), speed("fast")),
    row(model("small"), speed("fast")),
    row(model(), { ...speed("fast"), id: "replacement" })
  )

  const original = await resolveConfiguration(get, source, selected)
  assert.equal(original.config.tier, "fast")
  await assert.rejects(resolveConfiguration(get, worktree, selected), /parameter/)
  assert.deepEqual(requests, [
    initial(source),
    initial(worktree),
    [...initial(worktree), ["config.engine", "large"]]
  ])
})

test("sixteen explicit selections can use the full field and value limits", async () => {
  const id = "a".repeat(256)
  const value = "🌱".repeat(128)
  const parameters = Array.from({ length: 16 }, (_, index) => ({
    field: index === 0 ? id : "field-" + index,
    value
  }))
  const fields = parameters.map((entry) => field(entry.field, undefined, value, value))
  const { get, requests } = discovery(row(model(), ...fields))
  const { config } = await resolveConfiguration(get, source, { ...choice, parameters })

  assert.equal(Object.keys(config).length, 17)
  assert.equal(config[id], value)
  assert.equal(config["field-15"], value)
  assert.deepEqual(requests, [initial(source)])
})

test("malformed, repeated and reserved parameters are rejected before discovery", async () => {
  const { get, requests } = discovery()
  const tooMany = Array.from({ length: 17 }, (_, index) => ({ field: "f" + index, value: "a" }))
  const reserved = [
    "model",
    "mode",
    "thought_level",
    "reasoning",
    "reasoning_effort",
    "effort",
    "__proto__",
    "prototype",
    "constructor",
    "toString"
  ]
  const invalid = [
    null,
    false,
    2,
    {},
    [],
    "",
    " ",
    " a",
    "b ",
    "a\nb",
    "x\u0085",
    "x\u202ey",
    "x\u2028y",
    "\ud800",
    "x".repeat(257)
  ]
  for (const parameters of [
    null,
    false,
    fast,
    "tier",
    [null],
    [{}],
    [{ field: "tier" }],
    [{ value: "fast" }],
    [{ ...fast, other: true }],
    [fast, fast],
    [fast, { ...fast, value: "standard" }],
    tooMany,
    ...reserved.map((id) => [{ field: id, value: "x" }]),
    ...invalid.map((id) => [{ field: id, value: "x" }]),
    ...invalid.map((value) => [{ field: "x", value }])
  ]) {
    await assert.rejects(resolveConfiguration(get, source, { ...choice, parameters }), /parameter/)
  }
  assert.deepEqual(requests, [])
})

test("provider model, mode and effort IDs cannot be selected as ordinary parameters", async () => {
  const catalog = row(model(), effort(), field("permissions", "mode", "ask", "ask", "auto"))
  for (const [id, value, level] of [
    ["engine", "large", ""],
    ["permissions", "auto", ""],
    ["budget", "high", ""],
    ["budget", "high", "high"],
    ["budget", "low", "high"]
  ]) {
    const { get, requests } = discovery(catalog)
    const selected = { ...choice, effort: level, parameters: [{ field: id, value }] }
    await assert.rejects(resolveConfiguration(get, source, selected), /parameter/)
    assert.deepEqual(requests, [initial(source)])
  }
})

test("effort requires one safe, unambiguous select field", async () => {
  const unread = discovery()
  for (const value of ["high\u200b", "x".repeat(257)]) {
    const invalid = { ...choice, effort: value, parameters: [fast] }
    await assert.rejects(resolveConfiguration(unread.get, source, invalid), /effort/)
  }
  assert.deepEqual(unread.requests, [])

  const selected = { ...choice, effort: "high", parameters: [fast] }
  const legacy = { ...effort(), id: "reasoning_effort", category: undefined }
  for (const fields of [
    [legacy, effort()],
    [{ ...legacy, category: "model_config" }],
    [{ ...effort(), id: "mode" }],
    [{ ...effort(), id: "constructor" }],
    [{ ...effort(), id: "x".repeat(257) }],
    [{ ...effort(), id: "x\u0000" }],
    [{ ...effort(), enabled: null }],
    [{ ...effort(), options: [{ group: "invalid", value: "high" }] }],
    [{ ...effort(), type: "input" }]
  ]) {
    const { get, requests } = discovery(row(model(), speed("fast"), ...fields))
    await assert.rejects(resolveConfiguration(get, source, selected), /effort/)
    assert.deepEqual(requests, [initial(source)])
  }
})

test("launch only accepts exact, visible, unambiguous fields and choices", async () => {
  const selected = { ...choice, parameters: [fast] }
  const tier = speed()
  const [standard, quick] = tier.options
  const group = { group: "service", options: [quick] }
  const hidden = Array.from({ length: 16 }, (_, index) => field("a" + index, "speed", "x", "x"))
  const choices = Array.from({ length: 511 }, (_, index) => ({ value: String(index) }))
  for (const options of [
    [],
    [{ ...tier, id: "Tier", name: "tier" }],
    [{ ...tier, category: "mode" }],
    [{ ...tier, type: "text" }],
    [{ ...tier, enabled: false }],
    [{ ...tier, disabled: true }],
    [{ ...tier, blocked: true }],
    [tier, { ...tier, disabled: true, category: "mode" }],
    [{ ...tier, currentValue: "unknown" }],
    [{ ...tier, options: [] }],
    [{ ...tier, options: [standard, { value: "FAST", name: "fast" }] }],
    [{ ...tier, options: [standard, { ...quick, enabled: false }] }],
    [{ ...tier, options: [standard, { ...group, disabled: true }] }],
    [{ ...tier, options: [standard, { ...group, value: "fast" }] }],
    [{ ...tier, options: [standard, quick, group] }],
    [{ ...tier, options: [standard, quick, { ...quick, blocked: true }] }],
    [tier, ...hidden],
    [{ ...tier, options: [standard, ...choices, quick] }]
  ]) {
    const { get, requests } = discovery(row(model(), ...options))
    await assert.rejects(resolveConfiguration(get, source, selected), /parameter/)
    assert.deepEqual(requests, [initial(source)])
  }
})

test("an effort change cannot authorize a pick absent from the model's menu", async () => {
  const selected = { ...choice, effort: "high", parameters: [fast] }
  const ordinary = field("tier", "speed", "standard", "standard")
  const { get, requests } = discovery(
    row(model(), effort("low"), ordinary),
    row(model(), effort(), speed("fast"))
  )

  await assert.rejects(resolveConfiguration(get, source, selected), /parameter/)
  assert.deepEqual(requests, [initial(source)])
})

test("a dependent pick must still be offered before it enters the next query", async () => {
  const selected = { ...choice, parameters: [brief, fast] }
  const initialRow = row(model(), style(), speed())
  const changed = row(model(), speed("fast"), field("style", "model_config", "full", "full"))
  const { get, requests } = discovery(initialRow, changed)

  await assert.rejects(resolveConfiguration(get, source, selected), /parameter/)
  assert.deepEqual(requests, [
    initial(source),
    [...initial(source), ["config.engine", "large"], ["config.tier", "fast"]]
  ])
})

test("later changes must confirm the model, effort and all earlier parameter choices", async () => {
  const selected = { ...choice, effort: "high", parameters: [brief, fast] }
  const initialRow = row(model(), effort(), speed("fast"), style())
  const quick = speed("fast")
  const short = style("brief")
  for (const [reply, reason] of [
    [row(model("small"), effort(), quick, short), /model/],
    [row(model(), effort("low"), quick, short), /effort/],
    [row(model(), { ...effort(), id: "tokens" }, quick, short), /effort/],
    [row(model(), effort(), speed(), short), /confirm the selected parameter/],
    [row(model(), effort(), { ...quick, id: "other" }, short), /parameter/],
    [row(model(), effort(), { ...quick, category: "mode" }, short), /parameter/],
    [row(model(), effort(), { ...quick, disabled: true }, short), /parameter/],
    [row(model(), effort(), quick, quick, short), /parameter/],
    [row(model(), effort(), quick), /parameter/],
    [initialRow, /confirm the selected parameter/]
  ]) {
    const { get, requests } = discovery(initialRow, reply)
    await assert.rejects(resolveConfiguration(get, source, selected), reason)
    assert.deepEqual(requests, [
      initial(source),
      [
        ...initial(source),
        ["config.engine", "large"],
        ["config.budget", "high"],
        ["config.tier", "fast"],
        ["config.style", "brief"]
      ]
    ])
  }
})

test("a parameter confirmation cannot change accounts or reuse a failed inspection", async () => {
  const selected = { ...choice, parameters: [fast] }
  const initialRow = row(model(), speed())
  const confirmed = row(model(), speed("fast"))
  const account = (auth) => ({ ...confirmed, harness: { ...confirmed.harness, auth } })
  const accounts = [{ id: "other", isActive: true }]
  const inactive = [{ id: "team", isActive: false }]
  for (const [reply, reason] of [
    [account(undefined), /account/],
    [account({ activeAccountId: "other" }), /account/],
    [account({ activeAccountId: "team", accounts }), /account/],
    [account({ activeAccountId: "team", accounts: inactive }), /account/],
    [account({ activeAccountId: "team", accounts: [null] }), /account/],
    [{ ...confirmed, inspectionFailed: true }, /inspect/],
    [{ ...confirmed, unappliedConfigSelections: { tier: "fast" } }, /rejected/]
  ]) {
    const { get, requests } = discovery(initialRow, reply)
    await assert.rejects(resolveConfiguration(get, source, selected), reason)
    assert.equal(requests.length, 2)
  }
})

test("a refused parameter never appears in the diagnostic", async () => {
  const pick = { field: "private-field", value: "private-value" }
  const selected = { ...choice, parameters: [pick] }
  const offered = row(model(), field(pick.field, undefined, "auto", "auto", pick.value))
  const { get, requests } = discovery(offered, offered)

  await assert.rejects(resolveConfiguration(get, source, selected), (error) => {
    assert.match(error.message, /confirm the selected parameter/)
    assert.doesNotMatch(error.message, /private-field|private-value/)
    return true
  })
  assert.equal(requests.length, 2)
})
