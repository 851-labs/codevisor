import assert from "node:assert/strict"
import { test } from "node:test"

import { botConfig } from "./bot-config.mjs"

const choice = { harness: "studio", model: "large / +&?" }
const defaults = { ...choice, effort: "", parameters: [] }
const fast = { field: "tier", value: "fast" }
const brief = { field: "style", value: "brief" }
const failure = { message: "Could not verify bot settings." }

function field(id, category, currentValue, ...values) {
  return { id, category, currentValue, options: values.map((value) => ({ value })) }
}

function row(model = choice.model, ...fields) {
  const harness = {
    id: choice.harness,
    name: "Studio",
    auth: { activeAccountId: "team" },
    readiness: { state: "ready" }
  }
  const engine = field("engine.id", "model", model, "small", choice.model)
  return { harness, configOptions: [engine, ...fields] }
}

function settings(effort = "low", tier = "normal", style = "full") {
  const budget = field("budget", "thought_level", effort, "low", "high")
  const speed = field("tier", "speed", tier, "normal", "fast")
  speed.options = [{ group: "service", options: speed.options }]
  return row(choice.model, field("style", "model_config", style, "full", "brief"), budget, speed)
}

function fixture(...replies) {
  const calls = []
  const editor = botConfig(async (path) => {
    calls.push(path)
    const reply = await replies.shift()
    if (reply instanceof Error) throw reply
    if (!reply) throw new Error("Unexpected request")
    return { harnesses: [reply].flat() }
  })
  return { ...editor, calls }
}

async function selected(...replies) {
  const editor = fixture(row("small"), settings(), ...replies)
  await editor.choices()
  await editor.select(choice)
  return editor
}

test("discovery and model resolution use independent cwd and the actual model field", async () => {
  const initial = row("small")
  initial.harness.auth = { accounts: [{ id: "team", isActive: true }] }
  const other = row()
  other.harness.id = "other"
  const scoped = row(choice.model, field("budget", "thought_level", "low", "low", "high"))
  scoped.configOptions[0].options = [{ group: "new", options: [{ value: choice.model }] }]
  const editor = fixture([initial, other], scoped)

  const catalog = await editor.choices()
  assert.deepEqual(
    catalog.map((provider) => provider.id),
    ["studio", "other"]
  )
  assert.equal(catalog[0].configured, "small")
  assert.deepEqual(await editor.select(choice), {
    id: "studio",
    name: "Studio",
    models: [{ id: choice.model, name: choice.model }],
    configured: choice.model,
    efforts: [
      { id: "low", name: "low" },
      { id: "high", name: "high" }
    ],
    effort: "low"
  })
  assert.deepEqual(editor.calls, [
    "capabilities?cwd=",
    "capabilities?cwd=&harnessId=studio&config.engine.id=large+%2F+%2B%26%3F"
  ])
})

test("changed picks are confirmed cumulatively in menu order", async () => {
  const final = settings("high", "fast", "brief")
  final.configOptions.push(field("permissions", "mode", "ask", "ask", "auto"))
  const editor = await selected(settings(), settings("high"), settings("high", "fast"), final)
  const request = { ...choice, effort: "high", parameters: [brief, fast] }
  const result = await editor.configuration(request)
  assert.deepEqual(result, {
    "engine.id": choice.model,
    budget: "high",
    tier: "fast",
    style: "brief",
    permissions: "ask"
  })
  const model = "capabilities?cwd=&harnessId=studio&config.engine.id=large+%2F+%2B%26%3F"
  const level = model + "&config.budget=high"
  const speed = level + "&config.tier=fast"
  assert.deepEqual(editor.calls, [
    "capabilities?cwd=",
    model,
    model,
    level,
    speed,
    speed + "&config.style=brief"
  ])
})

test("empty effort keeps fresh defaults and hidden mode without raw values", async () => {
  const current = settings("high")
  const secret = field("private", "custom", "secret", "secret")
  current.configOptions.push(
    { ...field("mode", undefined, "plan", "plan"), hidden: true },
    { ...secret, type: "text" },
    { ...secret, id: "empty", options: [] },
    { ...secret, id: "missing", options: [{ value: "other" }] },
    { ...secret, id: "hidden", hidden: true },
    { ...secret, id: "off", enabled: false },
    { ...secret, id: "constructor" },
    { ...secret, id: "unsafe\u200b" },
    { ...secret, id: "dup" },
    { ...secret, id: "dup", disabled: true },
    field("ambiguous", "mode", "secret", "secret", "secret"),
    field("bad", "custom", "x\ny", "x\ny")
  )
  const editor = await selected(current)
  assert.deepEqual(await editor.configuration(defaults), {
    "engine.id": choice.model,
    budget: "high",
    tier: "normal",
    style: "full",
    mode: "plan"
  })
})

test("accountless harnesses keep legacy effort IDs and reject account drift", async () => {
  const legacy = row(choice.model, field("reasoning", undefined, "low", "low", "high"))
  delete legacy.harness.auth
  const high = structuredClone(legacy)
  high.configOptions[1].currentValue = "high"
  const editor = fixture(legacy, legacy, legacy, high, row())
  await editor.choices()
  await editor.select(choice)

  assert.deepEqual(await editor.configuration({ ...defaults, effort: "high" }), {
    "engine.id": choice.model,
    reasoning: "high"
  })
  assert.equal(editor.calls[3].endsWith("&config.reasoning=high"), true)
  await assert.rejects(editor.configuration(defaults), failure)
})

test("the menu cap limits overrides while preserving safe defaults", async () => {
  const extra = Array.from({ length: 17 }, (_, index) =>
    field("setting-" + (10 + index), "custom", "a", "a", "b")
  )
  const full = row(choice.model, ...extra)
  const editor = fixture(full, full, full)
  await editor.choices()
  const provider = await editor.select(choice)
  assert.equal(provider.parameters.length, 16)
  const parameters = [{ field: "setting-26", value: "b" }]
  await assert.rejects(editor.configuration({ ...defaults, parameters }), failure)
  assert.equal(editor.calls.length, 2)
  assert.equal((await editor.configuration(defaults))["setting-26"], "a")
})

test("invalid accounts and ambiguous harnesses leave other providers available", async () => {
  const duplicate = row()
  duplicate.harness.id = "STUDIO"
  duplicate.harness.enabled = false
  const other = row()
  other.harness.id = "other"
  for (const auth of [
    { state: "expired" },
    { activeAccountId: "team", accounts: [{ id: "team", isActive: false }] },
    {
      accounts: [
        { id: "first", isActive: true },
        { id: "second", isActive: true }
      ]
    },
    { activeAccountId: "team", accounts: [{ id: "team" }, { id: "team" }] }
  ]) {
    const broken = row()
    broken.harness = { ...broken.harness, id: "broken", auth }
    const editor = fixture([row(), duplicate, broken, other])
    const catalog = await editor.choices()
    assert.deepEqual(
      catalog.map((provider) => provider.id),
      ["other"]
    )
    await assert.rejects(editor.select(choice), failure)
    assert.equal(editor.calls.length, 1)
  }
})

test("editing the returned menu cannot authorize an ineligible model", async () => {
  const large = { value: choice.model }
  const overflow = Array.from({ length: 512 }, (_, index) => ({ value: "m" + index }))
  for (const options of [
    [{ ...large, disabled: true }],
    [{ group: "off", hidden: true, options: [large] }],
    [large, { options: [{ ...large, enabled: false }] }],
    [large, ...overflow, large],
    [...overflow, large]
  ]) {
    const initial = row("small")
    initial.configOptions[0].options = [{ value: "small" }, ...options]
    const editor = fixture(initial, row())
    const [provider] = await editor.choices()
    assert.ok(provider.models.every((item) => item.id !== choice.model))
    provider.models.push({ id: choice.model })
    await assert.rejects(editor.select(choice), failure)
    assert.equal(editor.calls.length, 1)
  }
})

function invalidReplies() {
  const switched = row()
  switched.harness.auth.activeAccountId = "another"
  const lost = row()
  delete lost.harness.auth
  const replacement = row()
  replacement.configOptions[0].id = "other"
  const hidden = row()
  hidden.configOptions[0].options[1].hidden = true
  const duplicate = row()
  duplicate.configOptions[0].options.push({ value: choice.model })
  return [
    switched,
    lost,
    replacement,
    hidden,
    duplicate,
    row("small"),
    [row(), row()],
    { ...row(), inspectionFailed: true },
    { ...row(), unappliedConfigSelections: { "engine.id": choice.model } },
    new Error("private request and account data")
  ]
}

test("selection and save reject identity changes, failed inspection and fallback", async () => {
  for (const reply of invalidReplies()) {
    const editor = fixture(row(), reply)
    await editor.choices()
    await assert.rejects(editor.select(choice), failure)
    await assert.rejects(editor.configuration(defaults), failure)

    const ready = await selected(reply)
    await assert.rejects(ready.configuration(defaults), failure)
  }
})

test("save needs the verified model and exact overrides from its displayed menu", async () => {
  const editor = fixture(row(), settings())
  await assert.rejects(editor.select(choice), failure)
  await editor.choices()
  await assert.rejects(editor.configuration(defaults), failure)
  const provider = await editor.select(choice)
  provider.configured = "small"
  provider.efforts.push({ id: "max" })
  provider.parameters[0].options.push({ id: "secret" })

  for (const change of [
    { harness: "other" },
    { model: "small" },
    { effort: undefined },
    { effort: "max" },
    { parameters: undefined },
    { parameters: [fast, fast] },
    { parameters: [{ ...fast, extra: true }] },
    { parameters: [{ ...fast, value: "secret" }] },
    { parameters: [{ field: "budget", value: "low" }] },
    { parameters: [{ field: "engine.id", value: "small" }] },
    { parameters: [{ field: "mode", value: "plan" }] }
  ])
    await assert.rejects(editor.configuration({ ...defaults, ...change }), failure)
  assert.equal(editor.calls.length, 2)
})

test("stale or hidden overrides never enter the next query", async () => {
  const pick = { ...choice, effort: "high", parameters: [fast] }
  for (const alter of [
    (fields) => (fields[2].id = "replacement"),
    (fields) => (fields[3].options[0].hidden = true),
    (fields) => (fields[3].options[0].options[1].disabled = true),
    (fields) => fields.push({ ...fields[3], hidden: true })
  ]) {
    const fresh = settings()
    alter(fresh.configOptions)
    const editor = await selected(fresh)
    await assert.rejects(editor.configuration(pick), failure)
    assert.equal(editor.calls.length, 3)
  }
})

test("later replies must retain earlier selections, field roles and account", async () => {
  const changed = settings("high", "fast")
  changed.harness.auth.activeAccountId = "other"
  const refused = { ...settings("high", "fast"), unappliedConfigSelections: { tier: "fast" } }
  const renamed = settings("high", "fast")
  renamed.configOptions[2].id = "other"
  for (const reply of [settings("low", "fast"), settings("high"), changed, refused, renamed]) {
    const editor = await selected(settings(), settings("high"), reply)
    const request = { ...choice, effort: "high", parameters: [fast] }
    await assert.rejects(editor.configuration(request), failure)
    assert.equal(editor.calls.length, 5)
  }
})

test("a failed reselection or refresh invalidates the previous decision", async () => {
  const editor = await selected(row("small"), new Error("private failure"))
  await assert.rejects(editor.select(choice), failure)
  await assert.rejects(editor.configuration(defaults), failure)
  await assert.rejects(editor.choices(), failure)
  await assert.rejects(editor.select(choice), failure)
  assert.equal(editor.calls.length, 4)
})

test("late discovery and model replies cannot replace newer decisions", async () => {
  const discovery = Promise.withResolvers()
  const selection = Promise.withResolvers()
  const editor = fixture(discovery.promise, row(), selection.promise, row("small"), row("small"))
  const old = editor.choices()
  await editor.choices()
  const pending = editor.select(choice)
  const small = { harness: choice.harness, model: "small" }
  await editor.select(small)
  discovery.resolve([])
  selection.resolve(row())
  await assert.rejects(old, failure)
  await assert.rejects(pending, failure)
  assert.deepEqual(await editor.configuration({ ...defaults, ...small }), { "engine.id": "small" })
})

test("a superseded save cannot send further overrides or return stale settings", async () => {
  const pending = Promise.withResolvers()
  const editor = await selected(pending.promise, row("small"))
  const save = editor.configuration({ ...defaults, parameters: [fast] })
  await editor.select({ ...choice, model: "small" })
  pending.resolve(settings())
  await assert.rejects(save, failure)
  assert.equal(editor.calls.length, 4)
})

test("only the latest configuration can finish even for the same model", async () => {
  const pending = Promise.withResolvers()
  const editor = await selected(pending.promise, settings("high"))
  const earlier = editor.configuration(defaults)
  const latest = await editor.configuration(defaults)
  pending.resolve(settings("low"))
  await assert.rejects(earlier, failure)
  assert.equal(latest.budget, "high")
})
