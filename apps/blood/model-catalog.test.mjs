import assert from "node:assert/strict"
import { test } from "node:test"

import { availableParameters, projectCatalog } from "./model-catalog.mjs"

function capability(id, ...configOptions) {
  const harness = { id, name: "Studio", readiness: { state: "ready" } }
  return { harness, configOptions }
}

function select(id, overrides = {}) {
  return { id, currentValue: "on", options: [{ value: "on" }], ...overrides }
}

function model() {
  return select("model", { currentValue: "small", options: [{ value: "small" }] })
}

function catalog(...fields) {
  return projectCatalog({ harnesses: [capability("studio", ...fields)] })
}

test("grouped pickers preserve server values and expose only New Chat display data", () => {
  const configured = "Lab/A+b&x=#1"
  const current = "fine / 詳細"
  const row = capability(
    "studio",
    {
      id: "provider.model",
      category: "model",
      currentValue: configured,
      options: [
        { group: "one", name: "One", options: [{ value: "small" }] },
        {
          group: "two",
          name: "Two",
          options: [{ value: configured, name: "Large", description: "private" }]
        }
      ]
    },
    {
      id: "provider.budget",
      name: "  Thinking\nbudget ",
      category: "thought_level",
      currentValue: "high",
      description: "private",
      options: [{ group: "levels", options: [{ value: "high", name: "High" }] }]
    },
    {
      id: "Style+&=?",
      type: "select",
      category: "model_config",
      name: " Style ",
      currentValue: current,
      description: "private",
      options: [
        {
          group: "detail",
          name: "Details",
          options: [{ value: "short" }, { value: current, name: "Fine", description: "private" }]
        }
      ]
    }
  )
  row.harness.auth = { accounts: [{ id: "private" }] }
  row.harness.readiness.detail = "private"
  row.credentials = "private"
  row.diagnostics = ["private"]
  const before = structuredClone(row)

  const parameters = [
    {
      field: "Style+&=?",
      name: "Style",
      current,
      speed: false,
      options: [
        { id: "short", name: "short" },
        { id: current, name: "Fine" }
      ]
    }
  ]
  assert.deepEqual(projectCatalog({ harnesses: [row] }), [
    {
      id: "studio",
      name: "Studio",
      models: [
        { id: "small", name: "small" },
        { id: configured, name: "Large" }
      ],
      configured,
      efforts: [{ id: "high", name: "High" }],
      effort: "high",
      effort_title: "Thinking budget",
      parameters
    }
  ])
  assert.deepEqual(availableParameters(row.configOptions), parameters)
  assert.deepEqual(row, before)
})

test("Swift menu order uses category then name while speed also recognizes the raw ID", () => {
  const fields = [
    select("speed", { name: "Turbo" }),
    select("size", { category: "model_config", name: "Window" }),
    select("Notes", { category: "custom", name: "Alpha" }),
    select("tier", { category: "speed", name: "Priority" }),
    select("notes", { category: "model_config", name: "Detail" }),
    select("mode", { category: "speed" }),
    select("approval", { category: "mode" }),
    select("engine", { category: "model" }),
    select("model", { category: "model_config" }),
    select("tokens", { category: "thought_level" })
  ]

  const menu = availableParameters(fields)
  assert.deepEqual(
    menu.map(({ field, speed }) => [field, speed]),
    [
      ["tier", true],
      ["notes", false],
      ["size", false],
      ["Notes", false],
      ["speed", true]
    ]
  )
})

test("uncategorized legacy effort IDs stay in the reasoning picker with no invented title", () => {
  for (const id of ["thought_level", "reasoning", "reasoning_effort", "effort"]) {
    const [provider] = catalog(model(), select(id, { name: " \t" }))
    assert.deepEqual(provider, {
      id: "studio",
      name: "Studio",
      models: [{ id: "small", name: "small" }],
      configured: "small",
      efforts: [{ id: "on", name: "on" }],
      effort: "on"
    })
  }
})

test("ambiguous or unavailable reasoning never becomes an extra setting", () => {
  const level = select("budget", { category: "thought_level", name: "Depth" })
  for (const fields of [
    [level, select("reasoning")],
    [level, { ...level, id: "depth" }],
    [level, select("budget")],
    [{ ...level, type: "text" }],
    [{ ...level, disabled: true }],
    [{ ...level, options: [{ value: "on", blocked: true }] }],
    [select("effort", { category: "speed" })],
    [select("mode", { category: "thought_level" })]
  ]) {
    const [provider] = catalog(model(), ...fields)
    assert.deepEqual(provider.efforts, [])
    assert.equal(provider.effort, "")
    assert.equal(Object.hasOwn(provider, "effort_title"), false)
    assert.equal(Object.hasOwn(provider, "parameters"), false)
  }
})

test("bad capability rows and ambiguous harness IDs cannot displace another provider", () => {
  for (const input of [null, {}, { harnesses: {} }, { harnesses: "invalid" }])
    assert.deepEqual(projectCatalog(input), [])

  const row = capability("other", model())
  const good = capability("studio", model())
  const harnesses = [
    null,
    {},
    { ...row, configOptions: {} },
    capability("not valid", model()),
    capability("dup", model()),
    capability("DUP", model()),
    good
  ]
  const result = projectCatalog({ harnesses })
  assert.deepEqual(
    result.map((provider) => provider.id),
    ["studio"]
  )

  for (const bad of [
    { ...row, inspectionFailed: true },
    { ...row, unappliedConfigSelections: { model: "small" } },
    { ...row, harness: { ...row.harness, enabled: false } },
    { ...row, harness: { ...row.harness, readiness: undefined } }
  ])
    assert.deepEqual(projectCatalog({ harnesses: [bad] }), [])
})

test("a provider needs one selectable model field with a nonempty available model", () => {
  for (const fields of [
    [],
    [model(), select("engine", { category: "model" })],
    [model(), select("model", { category: "mode" })],
    [{ ...model(), category: "mode" }],
    [{ ...model(), type: "text" }],
    [{ ...model(), enabled: false }],
    [{ ...model(), options: null }],
    [{ ...model(), options: [] }],
    [{ ...model(), options: [null, {}, { value: "" }, { value: "   " }, { value: "\u200b" }] }],
    [{ ...model(), options: [{ value: "small", disabled: true }] }],
    [{ ...model(), options: [{ blocked: true, options: [{ value: "small" }] }] }]
  ])
    assert.deepEqual(catalog(...fields), [])
})

test("a legacy model field without a usable launch key cannot supply choices", () => {
  const models = {
    category: "model",
    currentValue: "hidden",
    options: [
      null,
      { value: "both", options: [{ value: "child" }] },
      { group: "bad", options: "bad" },
      { group: "hidden", enabled: false, options: [{ value: "hidden" }] },
      {
        group: "valid",
        options: [
          { value: "one", name: "First" },
          { value: "nested", options: [{ value: "too deep" }] },
          { value: "off", blocked: true },
          { value: "two", name: "\t \u200b" }
        ]
      },
      { value: "one", name: "Last" }
    ]
  }
  assert.deepEqual(catalog(null, models, { category: "thought_level", options: [] }), [])
  assert.deepEqual(catalog(models), [])
})

test("grouped legacy models keep unique labels and omit blocked or ambiguous choices", () => {
  const [provider] = catalog({
    id: "model",
    currentValue: "hidden",
    options: [
      { group: "hidden", enabled: false, options: [{ value: "hidden" }] },
      {
        group: "valid",
        options: [
          { value: "one", name: "First" },
          { value: "off", blocked: true },
          { value: "two", name: "\t \u200b" },
          { value: "ambiguous", name: "First" }
        ]
      },
      { value: "ambiguous", name: "Last" }
    ]
  })
  assert.deepEqual(provider, {
    id: "studio",
    name: "Studio",
    models: [
      { id: "one", name: "First" },
      { id: "two", name: "two" }
    ],
    efforts: [],
    effort: ""
  })
})

test("a parameter needs a unique field and an enabled, unambiguous current option", () => {
  for (const invalid of [undefined, null, "bad", {}, [null, [], false]])
    assert.deepEqual(availableParameters(invalid), [])

  const field = select("tier", { category: "speed" })
  for (const changes of [
    { id: undefined },
    { type: "text" },
    { enabled: false },
    { disabled: true },
    { blocked: true },
    { currentValue: undefined },
    { currentValue: "ON" },
    { options: {} },
    { options: [{ value: "on", disabled: true }, { value: "off" }] },
    { options: [{ blocked: true, options: field.options }] },
    { options: [{ value: "both", options: field.options }] },
    { options: [{ options: [{ options: field.options }] }] },
    { options: [...field.options, { options: field.options }] }
  ])
    assert.deepEqual(availableParameters([{ ...field, ...changes }]), [])

  assert.deepEqual(availableParameters([field, { ...field, enabled: false }]), [])
})

test("only unique enabled values can be picked, including across option groups", () => {
  const field = select("tier", {
    options: [
      { group: "first", options: [{ value: "on" }, { value: "same" }] },
      { group: "second", options: [{ value: "same" }, { value: "fast", enabled: false }] },
      { group: "third", disabled: true, options: [{ value: "slow" }] },
      { value: "extra", options: [] },
      { value: "off" }
    ]
  })
  const [parameter] = availableParameters([field])
  assert.deepEqual(parameter.options, [
    { id: "on", name: "on" },
    { id: "off", name: "off" }
  ])
})

test("a hidden duplicate past the display limit still makes the current option ambiguous", () => {
  const choices = Array.from({ length: 511 }, (_, index) => ({ value: String(index) }))
  const options = [{ value: "on" }, ...choices, { value: "on", enabled: false }]
  assert.deepEqual(availableParameters([select("tier", { options })]), [])
})

test("unsafe field keys and malformed IDs cannot be repaired into valid selections", () => {
  const invalid = [
    null,
    7,
    "",
    " on",
    "on ",
    "a\nb",
    "\ud800",
    "a\u200bb",
    "a\u2028b",
    "a\u2029b",
    "x".repeat(257)
  ]
  for (const id of [...invalid, "__proto__", "constructor", "prototype", "toString"])
    assert.deepEqual(availableParameters([select(id)]), [])

  const options = invalid.map((value) => ({ value }))
  options.push({ value: "on" })
  const [parameter] = availableParameters([select("tier", { options })])
  assert.deepEqual(parameter.options, [{ id: "on", name: "on" }])
})

test("labels are bounded independently of exact 256-unit field and option values", () => {
  const field = "a".repeat(256)
  const current = "🌱".repeat(128)
  const label = "b".repeat(256)
  const name = label + "overflow"
  const options = [{ value: current, name }]
  const level = select("effort", { name })
  const setting = select(field, { currentValue: current, name, options })
  const [provider] = catalog(model(), level, setting)
  assert.equal(provider.effort_title, label)
  assert.deepEqual(provider.parameters, [
    { field, name: label, current, speed: false, options: [{ id: current, name: label }] }
  ])
})

test("the model limit counts distinct available IDs and omits an unlisted default", () => {
  const options = Array.from({ length: 514 }, (_, index) => ({ value: "m" + index }))
  const [provider] = catalog({
    id: "model",
    currentValue: "m513",
    options: [{ value: "" }, { value: "m0" }, { value: "x".repeat(257) }, ...options]
  })
  assert.equal(provider.models.length, 512)
  assert.equal(provider.models[0].id, "m1")
  assert.equal(provider.models.at(-1).id, "m512")
  assert.equal(Object.hasOwn(provider, "configured"), false)
})

test("the sixteen extra slots go to the first resolved settings in menu order", () => {
  const extras = Array.from({ length: 17 }, (_, index) => select("setting" + (30 - index)))
  const [provider] = catalog(
    model(),
    ...extras,
    select("level", { category: "thought_level" }),
    select("absent", { category: "speed", currentValue: "missing" }),
    select("tier", { category: "speed" })
  )
  assert.equal(provider.parameters.length, 16)
  assert.equal(provider.parameters[0].field, "tier")
  assert.equal(provider.parameters.at(-1).field, "setting28")
})
