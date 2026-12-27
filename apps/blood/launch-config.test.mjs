import assert from "node:assert/strict"
import { test } from "node:test"

import { frameCapabilities, resolveConfiguration } from "./launch-config.mjs"

async function configuration(get, folder, selected) {
  return (await resolveConfiguration(get, folder, selected)).config
}

const path = "/checkout/A + B & C?#"
const choice = { harness: "muse-code", model: "spark", effort: "" }
const base = { cwd: path, harnessId: "muse-code" }

function field(id, category, currentValue, ...values) {
  const options = values.map((value) => ({ value, name: value.toUpperCase() }))
  return { id, name: id, category, currentValue, options }
}

function capability(id, ...configOptions) {
  const harness = { id, enabled: true, readiness: { state: "ready" } }
  return { harness, configOptions }
}

function muse(model = "spark", effort = "medium") {
  const levels = model === "spark" ? ["medium", "high"] : ["minimal", "low"]
  return capability(
    "muse-code",
    field("model", "model", model, "spark", "lite"),
    field("thought_level", "thought_level", effort, ...levels)
  )
}

function replies(...catalogs) {
  const requests = []
  async function get(route) {
    const [resource, search] = route.split("?")
    assert.equal(resource, "capabilities")
    const query = new URLSearchParams(search)
    const parameters = Object.fromEntries(query)
    assert.equal(query.size, Object.keys(parameters).length)
    requests.push(parameters)
    assert.ok(catalogs.length, "Unexpected capabilities request")
    return { harnesses: catalogs.shift() }
  }
  return { get, requests }
}

test("only explicitly selected settings go into the session, even for current values", async () => {
  const row = muse()
  row.configOptions.push(field("speed", "speed", "fast", "fast", "standard"))
  const { get, requests } = replies([row], [row])

  assert.deepEqual(await configuration(get, path, choice), { model: "spark" })
  assert.deepEqual(await configuration(get, path, { ...choice, effort: "medium" }), {
    model: "spark",
    thought_level: "medium"
  })
  assert.deepEqual(requests, [base, base])
})

test("Muse checks the new model's effort tiers before requesting a different level", async () => {
  const { get, requests } = replies([muse()], [muse("lite", "minimal")], [muse("lite", "low")])
  const selected = { ...choice, model: "lite", effort: "low" }

  assert.deepEqual(await configuration(get, path, selected), {
    model: "lite",
    thought_level: "low"
  })
  assert.deepEqual(requests, [
    base,
    { ...base, "config.model": "lite" },
    { ...base, "config.model": "lite", "config.thought_level": "low" }
  ])
})

test("grouped model values and provider field IDs survive inspection and submission", async () => {
  const model = "provider/a+b&c=#1"
  const row = (current) => {
    const models = field("provider.model", "model", current, "small", model)
    models.options = [{ group: "lab", name: "Lab", options: models.options }]
    return capability("studio", models, field("tokens", "thought_level", "max", "max"))
  }
  const initial = row("small")
  initial.harness.auth = { activeAccountId: "team" }
  const scoped = row(model)
  scoped.harness.auth = { accounts: [{ id: "team", isActive: true }] }
  const { get, requests } = replies([muse(), initial], [scoped])

  const result = await configuration(get, path, { harness: "studio", model, effort: "max" })
  assert.deepEqual(result, { "provider.model": model, tokens: "max" })
  const query = { cwd: path, harnessId: "studio" }
  assert.deepEqual(requests, [query, { ...query, "config.provider.model": model }])
})

function reasoning(effort) {
  return capability(
    "codex",
    field("model", undefined, "code", "code"),
    field("reasoning", undefined, effort, "low", "high")
  )
}

test("an effort change on the current model verifies both uncategorized fields", async () => {
  const { get, requests } = replies([reasoning("low")], [reasoning("high")])
  const selected = { harness: "codex", model: "code", effort: "high" }

  assert.deepEqual(await configuration(get, path, selected), { model: "code", reasoning: "high" })
  const query = { cwd: path, harnessId: "codex" }
  assert.deepEqual(requests, [
    query,
    { ...query, "config.model": "code", "config.reasoning": "high" }
  ])
})

function studio(model) {
  return capability("studio", field("model", "model", model, "small", "large"))
}

test("a model without effort settings can launch only when effort is omitted", async () => {
  const { get } = replies([studio("small")], [studio("large")], [studio("large")])
  const selected = { harness: "studio", model: "large", effort: "" }

  assert.deepEqual(await configuration(get, path, selected), { model: "large" })
  await assert.rejects(configuration(get, path, { ...selected, effort: "high" }), /effort/)
})

test("missing or malformed choices fail before discovery", async () => {
  const { get, requests } = replies()
  for (const change of [
    { harness: "" },
    { model: " " },
    { model: 1 },
    { effort: undefined },
    { effort: " " }
  ])
    await assert.rejects(configuration(get, path, { ...choice, ...change }), /harness|effort/)
  assert.deepEqual(requests, [])
})

test("only one available, successfully inspected harness can supply settings", async () => {
  const row = muse()
  const disabled = { ...row.harness, enabled: false }
  const unready = { ...row.harness, readiness: { state: "unavailable" } }
  for (const entries of [
    [capability("other", ...row.configOptions)],
    [row, row],
    [{ ...row, harness: disabled }],
    [{ ...row, harness: unready }],
    [{ ...row, inspectionFailed: true }]
  ]) {
    const { get } = replies(entries)
    await assert.rejects(configuration(get, path, choice), /harness/)
  }
})

test("a choice must identify one offered value in one unambiguous field", async () => {
  const [model, level] = muse().configOptions
  const group = { group: "other", name: "Other", options: model.options }
  const selected = { ...choice, effort: "high" }
  for (const options of [
    [level],
    [model, { ...model, id: "other" }, level],
    [{ ...model, options: [group, group] }, level],
    [{ ...model, options: [{ ...group, disabled: true }] }, level],
    [{ ...model, options: [{ ...group, value: "other" }] }, level],
    [{ ...model, options: [{ name: "spark", value: "other" }] }, level],
    [model, { ...level, category: "speed" }],
    [model, level, { ...level, id: "tokens" }],
    [model, level, field(level.id, "speed", "high", "high")],
    [model, { ...level, options: [...level.options, ...level.options] }]
  ]) {
    const { get } = replies([capability("muse-code", ...options)])
    await assert.rejects(configuration(get, path, selected), /model|effort/)
  }
})

test("a scoped catalog must confirm the same account, field and requested model", async () => {
  const initial = muse()
  initial.harness.auth = { accounts: [{ id: "first", isActive: true }] }
  const scoped = muse("lite", "low")
  scoped.harness.auth = { activeAccountId: "first" }
  const [model] = scoped.configOptions
  const selected = { ...choice, model: "lite" }

  const changed = { ...scoped.harness, auth: { activeAccountId: "second" } }
  for (const [row, reason] of [
    [initial, /confirm the selected model/],
    [{ ...scoped, inspectionFailed: true }, /inspect/],
    [{ ...scoped, unappliedConfigSelections: { model: "lite" } }, /rejected/],
    [{ ...scoped, configOptions: [{ ...model, id: "replacement" }] }, /confirm the selected model/],
    [{ ...scoped, harness: changed }, /account/]
  ]) {
    const { get } = replies([initial], [row])
    await assert.rejects(configuration(get, path, selected), reason)
  }
})

test("a new model cannot inherit the previous model's unsupported effort", async () => {
  const { get, requests } = replies([muse()], [muse("lite", "minimal")])
  const selected = { ...choice, model: "lite", effort: "high" }
  await assert.rejects(configuration(get, path, selected), /effort/)
  assert.equal(requests.length, 2)
})

test("effort inspection rejects a refused level, silent fallback or model switch", async () => {
  const selected = { ...choice, effort: "high" }
  const scoped = muse("spark", "high")
  const [model, level] = scoped.configOptions
  for (const [row, reason] of [
    [{ ...scoped, unappliedConfigSelections: { thought_level: "high" } }, /rejected/],
    [muse(), /confirm the selected effort/],
    [{ ...scoped, configOptions: [{ ...model, currentValue: "lite" }, level] }, /model/],
    [{ ...scoped, configOptions: [model, { ...level, id: "other" }] }, /effort/]
  ]) {
    const { get } = replies([muse()], [row])
    await assert.rejects(configuration(get, path, selected), reason)
  }
})

test("a failed identity check during inspection aborts the launch without a fallback", async () => {
  const failure = new Error("Server changed")
  const get = async (route) => {
    if (route.includes("config.model=")) throw failure
    return { harnesses: [muse()] }
  }
  await assert.rejects(configuration(get, path, { ...choice, model: "lite" }), failure)
})

test("an explicit New Chat frame only inspects the selected harness", async () => {
  const row = muse()
  const { get, requests } = replies([row])
  const result = await frameCapabilities(get, { ...choice, effort: "high" })
  assert.deepEqual(requests, [{ harnessId: "muse-code" }])
  assert.deepEqual(result, { harnesses: [row] })
})

test("a frame of the chooser keeps every provider and resolves model-specific effort", async () => {
  const other = capability("garden", field("model", "model", "rose", "rose"))
  const initial = muse()
  const selected = muse("lite", "minimal")
  for (const row of [initial, selected]) row.configOptions[0].id = "provider.model"
  const { get, requests } = replies([other, initial], [selected])
  const options = { ...choice, model: "lite", effort: "low", models: true }
  const result = await frameCapabilities(get, options)
  assert.deepEqual(requests, [{}, { harnessId: choice.harness, "config.provider.model": "lite" }])
  assert.deepEqual(result, { harnesses: [other, selected] })
  assert.equal(initial.configOptions[0].currentValue, "spark")
  const unselected = replies([other, initial])
  assert.deepEqual(await frameCapabilities(unselected.get, { models: true }), {
    harnesses: [other, initial]
  })
  assert.deepEqual(unselected.requests, [{}])
})

test("frame discovery rejects stale effort, ambiguous results, and account replacement", async () => {
  const changed = muse("lite", "minimal")
  changed.harness.auth = { activeAccountId: "another-account" }
  const duplicate = muse()
  duplicate.configOptions[0].options.push({ value: "lite" })
  for (const [first, second, reason] of [
    [[muse()], [changed], /account changed/],
    [[duplicate], [], /unavailable/],
    [[muse(), muse()], [], /identify the selected harness/],
    [[{ ...muse(), inspectionFailed: true }], [], /inspect the selected harness/],
    [[muse()], [muse()], /confirm the selected model/],
    [[muse()], [muse("lite", "minimal")], /effort is unavailable/]
  ]) {
    const { get } = replies(first, second)
    const options = { harness: choice.harness, model: "lite", effort: "high" }
    await assert.rejects(frameCapabilities(get, options), reason)
  }
})
