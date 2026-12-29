import assert from "node:assert/strict"
import { test } from "node:test"

import { readActivity } from "./activity.mjs"

const route = "work:chat:turn:1"
const reply = { route: "chat", ok: true, lines: [{ user: false, detail: route }] }

function read(calls, key = route) {
  const entries = calls.map((call, position) => ({
    position,
    payload: { sessionUpdate: "tool_call", ...call }
  }))
  return readActivity(key, reply, () => ({ itemId: "turn", revision: 1, entries }))
}

test("mixed groups send only visible, recognized kind overrides and keep integration icons", async () => {
  const codevisorExecution = { icon: { kind: "builtin", id: "browser" } }
  const { steps } = await read([
    { kind: "read", title: "First" },
    { kind: "edit", title: "Change", status: "failed", icon: "book" },
    { kind: "read", title: "Second" },
    { kind: "search", title: "codevisor.skills", _meta: { codevisorExecution } },
    { kind: "other", title: "Tool" },
    { kind: "x".repeat(1024), title: "Unknown" },
    { kind: "execute", title: "Run", _meta: { codevisorExecution } },
    {
      kind: "search",
      title: " Tool_Search ",
      _meta: { codevisorExecution, codevisorSkill: { name: "hidden" } }
    },
    { kind: "delete", title: "<codevisor-hidden>" }
  ])

  assert.equal(steps.length, 1)
  assert.equal(steps[0].kind, "read")
  assert.deepEqual(steps[0].labels, [
    { text: "First", failed: false },
    { text: "Change", failed: true, kind: "edit" },
    { text: "Second", failed: false },
    { text: "Listed skills", failed: false, icon: "book" },
    { text: "Tool", failed: false, kind: "other" },
    { text: "Unknown", failed: false, kind: "other" },
    { text: "Run", failed: false, kind: "execute" },
    { text: "Searched available tools", failed: false, icon: "magnifyingglass" }
  ])
})

test("an unclassified last call never borrows a destructive action from the group", async () => {
  const { steps } = await read([
    { kind: "delete", title: "First" },
    { kind: "delete", title: "Second" },
    { title: "Inspect" }
  ])
  assert.equal(steps[0].kind, "delete")
  assert.deepEqual(steps[0].labels.at(-1), { text: "Inspect", failed: false, kind: "other" })
})

test("workflow marks follow the tool call status even when execution state lags", async () => {
  const codevisorExecution = {
    state: "running",
    icon: { kind: "site", origin: "https://garden.example" },
    activeIcon: { kind: "mcp", serverId: "garden-server", host: "internal.example" }
  }
  const statuses = ["pending", "in_progress", undefined, "completed", "failed", "cancelled"]
  const calls = statuses.map((status) => ({
    title: "execute",
    status,
    _meta: { codevisorExecution },
    meta: { codevisorExecution: { icon: { kind: "builtin", id: "computer" } } }
  }))
  const { steps } = await read(calls)
  const active = "point.3.connected.trianglepath.dotted"
  assert.deepEqual(
    steps[0].labels.map((label) => label.icon),
    [active, active, active, "globe", "globe", "globe"]
  )
})

test("workflow labels omit artwork, identifiers and unsafe descriptions", async () => {
  const cases = [
    [{ kind: "app", bundleId: "example.garden", path: "/Garden.app" }, "display"],
    [{ kind: "builtin", id: "browser" }, "globe"],
    [{ kind: "builtin", id: "computer" }, "display"],
    [{ kind: "builtin", id: "codevisor" }, "codevisor.mark"],
    [{ kind: "builtin", id: "star" }, "puzzlepiece.extension"],
    [{ kind: "site", origin: "" }, "puzzlepiece.extension"],
    [{ kind: "mcp", serverId: 1 }, "puzzlepiece.extension"],
    [{ kind: "app", path: "/Garden.app" }, "puzzlepiece.extension"],
    [{ kind: "symbol", name: "book" }, "puzzlepiece.extension"],
    ["globe", "puzzlepiece.extension"]
  ]
  const calls = cases.map(([icon]) => ({
    title: "mcp__codevisor__execute",
    rawInput: { description: "<codevisor-hidden>", icon: "book" },
    meta: { codevisorExecution: { icon, description: "Internal", error: "Diagnostics" } }
  }))
  const { steps } = await read(calls)
  assert.deepEqual(
    steps[0].labels,
    cases.map(([, icon]) => ({ text: "Ran an integration workflow", failed: false, icon }))
  )
})

test("invalid references fall through to the other icon but unknown builtins are generic", async () => {
  const browser = { kind: "builtin", id: "browser" }
  const calls = [
    { status: "in_progress", activeIcon: { kind: "builtin", id: null }, icon: browser },
    { status: "completed", icon: { kind: "app", bundleId: "" }, activeIcon: browser },
    { status: "completed", icon: { kind: "builtin", id: "unknown" }, activeIcon: browser }
  ].map(({ status, ...codevisorExecution }) => ({
    title: "herdman.execute",
    status,
    _meta: { codevisorExecution }
  }))
  const { steps } = await read(calls)
  assert.deepEqual(
    steps[0].labels.map((label) => label.icon),
    ["globe", "globe", "puzzlepiece.extension"]
  )
})

test("changing only a workflow icon preserves the standalone result and its route", async () => {
  const call = {
    title: "codevisor.execute",
    toolCallId: "weather",
    status: "completed",
    rawInput: { description: "Check weather\nInternal" },
    content: [{ type: "content", content: { type: "text", text: '{"result":"Sunny"}' } }]
  }
  const original = await read([call])
  const result = original.steps[0].result
  assert.match(result, /^work:chat:turn:1:0:[a-f0-9]{64}$/)

  const icon = { kind: "mcp", serverId: "weather-server", host: "internal.example" }
  const updated = [{ ...call, _meta: { codevisorExecution: { icon } } }]
  const { steps } = await read(updated)
  assert.deepEqual(steps, [
    {
      kind: "integration",
      text: "Check weather",
      failed: false,
      labels: [],
      icon: "point.3.connected.trianglepath.dotted",
      result
    }
  ])
  assert.deepEqual(await read(updated, result), {
    route: result,
    ok: true,
    output: "Sunny",
    truncated: false
  })
})
