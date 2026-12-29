import assert from "node:assert/strict"
import { test } from "node:test"

import { conversation } from "./conversation.mjs"
import { chat, sessionId } from "./delivery-fixture.mjs"

function read({ stateUpdates, ...settings } = {}) {
  const { expected, detail } = chat()
  const session = { ...detail.session, ...settings }
  return conversation(expected, { session, items: [], stateUpdates })
}

function snapshot(...configOptions) {
  return { sessionUpdate: "config_option_update", configOptions }
}

const model = {
  id: "model",
  category: "model",
  currentValue: "gpt-5.5",
  options: [{ value: "gpt-5.5", name: "GPT-5.5" }]
}

const effort = {
  id: "effort",
  category: "thought_level",
  currentValue: "medium",
  options: [{ value: "medium", name: "Medium" }]
}

test("Codex exposes only the saved model and reasoning before runtime discovery", () => {
  const reply = read({
    configSelections: {
      model: "gpt-5.3-codex",
      effort: "xhigh",
      thought_level: "low",
      speed: "fast",
      modelName: "Private label",
      instructions: "Private instructions"
    }
  })
  assert.deepEqual(reply, {
    route: sessionId,
    ok: true,
    lines: [],
    harness: "codex",
    model: "gpt-5.3-codex",
    effort: "X-High"
  })
})

test("Claude keeps the saved context suffix and Max until model options arrive", () => {
  const settings = {
    harnessId: "claude-code",
    configSelections: { model: "opus[1m]", effort: "max" }
  }
  for (const stateUpdates of [[], [{ sessionUpdate: "current_mode_update" }], [snapshot()]]) {
    const reply = read({ ...settings, stateUpdates })
    assert.equal(reply.harness, "claude-code")
    assert.equal(reply.model, "opus[1m]")
    assert.equal(reply.effort, "Max")
  }
})

test("only known saved effort keys and levels reach the toolbar", () => {
  for (const [selection, expected] of [
    [{ reasoning: "minimal" }, "Minimal"],
    [{ reasoning_effort: "persistent" }, "Persistent"],
    [{ thought_level: "high" }, "High"],
    [{ custom_effort: "high" }, ""],
    [{ effort: "unknown", thought_level: "low" }, ""],
    [{ effort: ["high"] }, ""],
    [{ effort: "high\n" }, ""]
  ]) {
    const configSelections = { model: "gpt-5.4", ...selection }
    assert.equal(read({ configSelections }).effort, expected)
  }
  const configSelections = { model: "claude-sonnet-4-6", effort: "persistent" }
  assert.equal(read({ harnessId: "claude-code", configSelections }).effort, "")
})

test("Pi and OpenCode show their saved effort values before connecting", () => {
  for (const [harnessId, level, name] of [
    ["pi", "off", "Off"],
    ["pi", "max", "Max"],
    ["opencode", "default", "Default"]
  ]) {
    assert.equal(
      read({ harnessId, configSelections: { model: "acme/blue", effort: level } }).effort,
      name
    )
  }
})

test("withdrawn saved choices are omitted without inventing a replacement", () => {
  const withdrawn = read({ unavailableConfigSelections: { model: "gpt-5.4" } })
  assert.equal(withdrawn.model, "")
  assert.equal(withdrawn.effort, "")

  const reduced = read({ unavailableConfigSelections: { effort: "high" } })
  assert.equal(reduced.model, "gpt-5.4")
  assert.equal(reduced.effort, "")
})

test("a withdrawn model stays unselected even if the runtime falls back to a different model", () => {
  const stateUpdates = [snapshot(model, effort)]
  const unavailableConfigSelections = { model: "gpt-5.4", effort: "medium" }
  const reply = read({ stateUpdates, unavailableConfigSelections })
  assert.equal(reply.model, "")
  assert.equal(reply.effort, "")
})

test("malformed or private saved values cannot become provisional model names", () => {
  for (const value of [
    undefined,
    "default",
    { name: "GPT-5.4" },
    "gpt-5.4\nmore",
    "gpt-5.4\u202e",
    "gpt-5.4\ud800",
    "private-account",
    "package.json",
    "<codevisor-event>",
    "file:///local/model",
    "a".repeat(257)
  ]) {
    const reply = read({ configSelections: { model: value, effort: "high" } })
    assert.equal(reply.model, "")
    assert.equal(reply.effort, "")
  }
})

test("nonpublic sessions and saved settings cannot contribute labels", () => {
  for (const settings of [
    { isBot: true },
    { metadata: { private: true } },
    { configSelections: { model: "gpt-5.4", effort: "high", hidden: true } }
  ]) {
    const reply = read(settings)
    assert.equal(reply.model, "")
    assert.equal(reply.effort, "")
  }
})

test("the last configuration replaces saved and previous labels as one snapshot", () => {
  const group = { name: "Private group", group: "a", options: model.options }
  const live = snapshot({ ...model, options: [group] }, { ...effort, id: "budget" })
  const reply = read({ stateUpdates: [live, { sessionUpdate: "usage_update" }] })
  assert.equal(reply.model, "GPT-5.5")
  assert.equal(reply.effort, "Medium")
  assert.doesNotMatch(JSON.stringify(reply), /private/i)

  const changed = read({ stateUpdates: [live, snapshot(model)] })
  assert.equal(changed.model, "GPT-5.5")
  assert.equal(changed.effort, "")
})

test("grouped provider model IDs remain readable when used as display names", () => {
  const value = "openai/gpt-5.4"
  const group = { group: "openai", name: "OpenAI", options: [{ value, name: value }] }
  const live = snapshot({ ...model, currentValue: value, options: [group] })
  assert.equal(read({ harnessId: "pi", stateUpdates: [live] }).model, value)
})

test("an ambiguous provider field cannot label the model", () => {
  const engine = { ...model, id: "engine" }
  const other = { ...engine, category: "model_config" }
  assert.equal(read({ stateUpdates: [snapshot(engine)] }).model, "GPT-5.5")
  for (const duplicate of [model, other]) {
    assert.equal(read({ stateUpdates: [snapshot(engine, duplicate)] }).model, "")
  }
})

test("a runtime selection must be uniquely offered and public", () => {
  const [choice] = model.options
  const group = { group: "a", name: "Available", options: [choice] }
  for (const change of [
    { currentValue: "unlisted" },
    { category: "speed" },
    { metadata: { visibility: "private" } },
    { options: [group, group] },
    { options: [{ ...group, hidden: true }] },
    { options: [{ ...choice, disabled: true }] },
    { options: [{ ...choice, _meta: { audience: ["assistant"] } }] },
    { options: [{ ...choice, name: "Private label" }] },
    { options: [{ ...choice, name: "&lt;codevisor-event&gt;" }] },
    { options: [{ ...choice, name: "GPT\u2066" }] }
  ]) {
    const stateUpdates = [snapshot(model), snapshot({ ...model, ...change })]
    assert.equal(read({ stateUpdates }).model, "")
  }
  const unlisted = { ...effort, currentValue: "low" }
  assert.equal(read({ stateUpdates: [snapshot(model, unlisted)] }).effort, "")
})

test("a private, malformed or foreign update cannot disclose or revive settings", () => {
  const live = snapshot(model, effort)
  for (const change of [
    { private: true },
    { configOptions: {} },
    { sessionId: "another-chat" },
    { harnessAccountId: "another-account" }
  ]) {
    const reply = read({ stateUpdates: [live, { ...live, ...change }] })
    assert.equal(reply.model, "")
    assert.equal(reply.effort, "")
  }
})
