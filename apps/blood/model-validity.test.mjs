import assert from "node:assert/strict"
import { test } from "node:test"

import { resolveConfiguration } from "./launch-config.mjs"
import { projectCatalog, selectFields } from "./model-catalog.mjs"

function capability(id, ...configOptions) {
  return { harness: { id, readiness: { state: "ready" } }, configOptions }
}

function catalog(...fields) {
  return projectCatalog({ harnesses: [capability("studio", ...fields)] })
}

const model = {
  id: "provider.model",
  category: "model",
  currentValue: "small",
  options: [{ value: "small" }]
}

const effort = {
  id: "tokens",
  category: "thought_level",
  currentValue: "high",
  options: [{ value: "high" }]
}

test("a semantic category cannot substitute for a field ID or a string current value", () => {
  for (const change of [{ id: undefined }, { currentValue: undefined }, { currentValue: 1 }]) {
    assert.deepEqual(catalog({ ...model, ...change }), [])
    const [provider] = catalog(model, { ...effort, ...change })
    assert.equal(provider.configured, "small")
    assert.deepEqual(provider.efforts, [])
    assert.equal(provider.effort, "")
  }
})

test("malformed settings that prevent launch do not advertise unusable choices", () => {
  assert.deepEqual(catalog(model, null), [])
  for (const invalid of [null, {}, { value: "mixed", options: [] }, { options: [model] }]) {
    assert.deepEqual(catalog({ ...model, options: [...model.options, invalid] }), [])
    const [provider] = catalog(model, { ...effort, options: [...effort.options, invalid] })
    assert.deepEqual(provider.efforts, [])
  }
})

test("a repeated model has no winner even across groups or when one copy is disabled", () => {
  const first = { group: "a", options: [{ value: "small", name: "First" }] }
  const last = { group: "b", options: [{ value: "small", name: "Last" }] }
  const disabled = { ...last, disabled: true }
  const pairs = [
    [first, last],
    [first, disabled],
    [disabled, first]
  ]
  for (const pair of pairs) {
    assert.deepEqual(catalog({ ...model, options: pair }), [])
  }
})

test("an ambiguous default leaves unique alternatives available without selecting one", () => {
  const options = [...model.options, { value: "large" }, ...model.options]
  const [provider] = catalog({ ...model, options }, effort)
  assert.deepEqual(provider.models, [{ id: "large", name: "large" }])
  assert.equal(Object.hasOwn(provider, "configured"), false)
  assert.equal(provider.effort, "high")
})

test("a late duplicate removes its default and frees a slot for the next unique model", () => {
  const options = Array.from({ length: 512 }, (_, i) => ({ value: String(i) }))
  const late = { group: "hidden", blocked: true, options: model.options }
  const [provider] = catalog({ ...model, options: [...model.options, ...options, late] })
  assert.equal(provider.models.length, 512)
  assert.equal(provider.models[0].id, "0")
  assert.equal(provider.models.at(-1).id, "511")
  assert.equal(Object.hasOwn(provider, "configured"), false)
})

test("surviving choices launch by exact provider keys and values", async () => {
  const value = "Lab/A+b&x=#1"
  const options = [
    { group: "a", options: [{ value: "small" }, { value: value.toLowerCase(), name: "Lab" }] },
    { group: "b", options: [{ value, name: "Lab" }, { value: "small" }] }
  ]
  const speed = { id: "tier", category: "speed", currentValue: "high", options: effort.options }
  const fields = [{ ...model, type: "select", currentValue: value, options }, effort, speed]
  const page = { harnesses: [capability("studio", ...fields), capability("other", model)] }
  const [provider, other] = projectCatalog(page)
  assert.deepEqual(provider.models, [
    { id: value.toLowerCase(), name: "Lab" },
    { id: value, name: "Lab" }
  ])
  assert.equal(other.configured, "small")
  assert.equal(provider.configured, value)
  assert.equal(selectFields(fields)[0].current, value)

  const { config } = await resolveConfiguration(async () => page, "/project", {
    harness: provider.id,
    model: provider.configured,
    effort: provider.effort,
    parameters: provider.parameters.map(({ field, current }) => ({ field, value: current }))
  })
  assert.deepEqual(config, { "provider.model": value, tokens: "high", tier: "high" })
})
