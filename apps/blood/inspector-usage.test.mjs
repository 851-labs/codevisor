import assert from "node:assert/strict"
import { test } from "node:test"

import {
  availableContext,
  contextSummary,
  inspectorContext,
  inspectorLimits
} from "./inspector-usage.mjs"

const messages = { name: "Messages", tokens: 219_800, color: "permission" }
const deferred = { name: "MCP tools (deferred)", tokens: 247_700, isDeferred: true }
const linear = {
  name: "mcp__linear__list_issues",
  serverName: "linear",
  tokens: 912,
  isLoaded: true
}
const context = {
  totalTokens: 220_000,
  maxTokens: 1_000_000,
  categories: [messages, deferred],
  mcpTools: [linear]
}

const session = { harness: "codex", account: "managed-codex" }
const primary = {
  id: "primary",
  label: "5-hour limit",
  usedPercent: 37.4,
  durationMinutes: 300,
  resetsAt: "2025-10-21T01:00:00.999+02:00"
}
const weekly = { id: "secondary", label: "Weekly limit", usedPercent: 82 }
const credits = { hasCredits: true, unlimited: false, balance: "12.50" }
const limits = {
  state: "available",
  harnessId: session.harness,
  accountId: session.account,
  fetchedAt: "2025-10-20T20:00:00Z",
  windows: [primary, weekly],
  plan: "plus",
  credits
}

test("context projects only public counts and MCP names, with Swift's active and deferred order", () => {
  const categories = [
    deferred,
    { name: "Free space", tokens: 760_000 },
    { name: "Autocompact buffer", tokens: 20_000 },
    { name: "System prompt", tokens: 200 },
    messages
  ]
  const mcpTools = [
    { ...linear, rawInput: "secret", rawOutput: "private", id: "hidden" },
    { name: "mcp__notion__search", serverName: "notion", tokens: 600 },
    { name: "mcp__codevisor__execute", serverName: "codevisor", tokens: 0, isLoaded: false },
    { name: "mcp__codevisor__skills", serverName: "codevisor", tokens: 124, isLoaded: true }
  ]
  const raw = { ...context, categories, mcpTools, model: "/private/model", detail: "sensitive" }
  const before = structuredClone(raw)

  assert.deepEqual(inspectorContext(raw), {
    total: 220_000,
    limit: 1_000_000,
    categories: [
      { name: "Messages", tokens: 219_800, deferred: false },
      { name: "System prompt", tokens: 200, deferred: false },
      { name: "Autocompact buffer", tokens: 20_000, deferred: false },
      { name: "Free space", tokens: 760_000, deferred: false },
      { name: "MCP tools (deferred)", tokens: 247_700, deferred: true }
    ],
    tools: [
      { name: "mcp__linear__list_issues", server: "linear", tokens: 912, loaded: true },
      { name: "mcp__notion__search", server: "notion", tokens: 600, loaded: false },
      { name: "mcp__codevisor__execute", server: "codevisor", tokens: 0, loaded: false },
      { name: "mcp__codevisor__skills", server: "codevisor", tokens: 124, loaded: true }
    ]
  })
  assert.deepEqual(raw, before)
})

test("Codex categories preserve fractional counts and a zero total is available", () => {
  const raw = { totalTokens: 0, maxTokens: 200_000, categories: [], mcpTools: [] }
  assert.deepEqual(inspectorContext(raw), { total: 0, limit: 200_000, categories: [], tools: [] })
  const categories = [
    { name: "Input", tokens: 12.5 },
    { name: "Cached input", tokens: 30 },
    { name: "Output", tokens: 10 },
    { name: "Reasoning", tokens: 2.25 }
  ]
  assert.deepEqual(inspectorContext({ ...raw, totalTokens: 54.75, categories }), {
    total: 54.75,
    limit: 200_000,
    categories: [
      { name: "Cached input", tokens: 30, deferred: false },
      { name: "Input", tokens: 12.5, deferred: false },
      { name: "Output", tokens: 10, deferred: false },
      { name: "Reasoning", tokens: 2.25, deferred: false }
    ],
    tools: []
  })
})

test("context rejects unavailable, inconsistent, private and malformed snapshots as a whole", () => {
  for (const raw of [null, undefined, [], { used: 12, size: 100 }, { context }])
    assert.equal(inspectorContext(raw), undefined)

  for (const patch of [
    { totalTokens: -1 },
    { totalTokens: NaN },
    { totalTokens: Number.MAX_SAFE_INTEGER + 1 },
    { maxTokens: 0 },
    { maxTokens: Number.MIN_VALUE },
    { maxTokens: Infinity },
    { maxTokens: "200000" },
    { categories: undefined },
    { mcpTools: null },
    { categories: [messages, messages] },
    { mcpTools: [linear, { ...linear, isLoaded: false }] },
    { categories: [messages, null] },
    { categories: [{ ...messages, isDeferred: 0 }] },
    { categories: [{ ...messages, tokens: -1 }] },
    { mcpTools: [{ ...linear, isLoaded: "false" }] },
    { mcpTools: [{ ...linear, tokens: Infinity }] },
    { mcpTools: [{ ...linear, serverName: "notion" }] },
    { metadata: { sensitive: true } },
    { categories: [{ ...messages, visibility: "private" }] },
    { mcpTools: [{ ...linear, hidden: true }] }
  ])
    assert.equal(inspectorContext({ ...context, ...patch }), undefined)
})

test("limits bind to the verified account and strip all identity, detail and nested output", () => {
  const raw = {
    ...limits,
    accountEmail: "user@example.org",
    accountLabel: "Work",
    detail: "/private/path",
    rawOutput: "private",
    windows: [{ ...primary, detail: "secret" }, weekly],
    credits: { ...credits, rawOutput: "private" }
  }
  const before = structuredClone(raw)
  assert.deepEqual(inspectorLimits(raw, session), {
    plan: "plus",
    windows: [
      { name: "5-hour limit", percent: 37.4, minutes: 300, reset: 1_761_001_200 },
      { name: "Weekly limit", percent: 82, minutes: 0, reset: 0 }
    ],
    credits: "12.5"
  })
  assert.deepEqual(raw, before)
})

test("a different harness, active fallback account or absent binding cannot authorize a response", () => {
  for (const binding of [
    undefined,
    null,
    {},
    { harness: "codex" },
    { ...session, account: "default-codex" },
    { ...session, harness: "claude-code" }
  ])
    assert.equal(inspectorLimits(limits, binding), undefined)

  assert.equal(inspectorLimits({ ...limits, accountId: undefined }, session), undefined)
  for (const account of ["", null, "name@example.org", {}, "/tmp/account"]) {
    assert.equal(
      inspectorLimits({ ...limits, accountId: account }, { ...session, account }),
      undefined
    )
  }
})

test("unbound limits retain window order, clamp finite usage and default absent display fields", () => {
  const raw = {
    state: "available",
    harnessId: "claude-code",
    fetchedAt: limits.fetchedAt,
    windows: [
      { id: "seven-day", label: "Weekly limit", usedPercent: 112 },
      { id: "model-0", label: "Weekly Fable", usedPercent: -1 },
      { id: "model-1", label: "Weekly Sonnet 4.6", usedPercent: 5.75, durationMinutes: 10_080 },
      { id: "extra-usage", label: "Extra usage", usedPercent: 0.8 }
    ]
  }
  assert.deepEqual(inspectorLimits(raw, { harness: "claude-code" }), {
    plan: "",
    windows: [
      { name: "Weekly limit", percent: 100, minutes: 0, reset: 0 },
      { name: "Weekly Fable", percent: 0, minutes: 0, reset: 0 },
      { name: "Weekly Sonnet 4.6", percent: 5.75, minutes: 10_080, reset: 0 },
      { name: "Extra usage", percent: 0.8, minutes: 0, reset: 0 }
    ],
    credits: ""
  })
})

test("provider labels retain spaces, punctuation and case without accepting free text", () => {
  for (const [harness, plan, label] of [
    ["grok-build", "SuperGrok Heavy", "Weekly credits"],
    ["cursor", "Ultra", "API models"],
    ["claude-code", "max", "Weekly OAuth apps"],
    ["antigravity", undefined, "Gemini Models · 5-hour"],
    ["antigravity", undefined, "Claude and GPT models · Weekly"],
    ["codex", "pro", "2-day limit"],
    ["muse-code", undefined, "Session limit"]
  ]) {
    const windows = [{ ...weekly, label }]
    const raw = { ...limits, harnessId: harness, plan, windows, credits: undefined }
    assert.deepEqual(inspectorLimits(raw, { ...session, harness }), {
      plan: plan ?? "",
      windows: [{ name: label, minutes: 0, reset: 0, percent: 82 }],
      credits: ""
    })
  }
})

test("credits distinguish availability, unlimited use, numeric balances and Grok dollars", () => {
  for (const [value, expected] of [
    [{ hasCredits: false, unlimited: false }, ""],
    [{ hasCredits: false, unlimited: true }, "Unlimited"],
    [{ hasCredits: true, unlimited: false }, "Available"],
    [{ ...credits, balance: "0" }, "0"],
    [{ ...credits, balance: "1000.126" }, "1,000.13"],
    [{ ...credits, balance: "$12.50" }, "$12.50"]
  ]) {
    assert.equal(inspectorLimits({ ...limits, credits: value }, session).credits, expected)
  }
})

test("usage requires complete public windows with valid identities, timing and numbers", () => {
  for (const raw of [null, undefined, [], { limits }])
    assert.equal(inspectorLimits(raw, session), undefined)

  for (const patch of [
    { state: "unavailable" },
    { state: undefined },
    { fetchedAt: undefined },
    { fetchedAt: "yesterday" },
    { partial: true },
    { windows: [] },
    { windows: [null] },
    { windows: [primary, { ...weekly, id: primary.id }] },
    { windows: [primary, { ...weekly, label: primary.label }] },
    { plan: null },
    { credits: { ...credits, unlimited: 0 } },
    { credits: { ...credits, hasCredits: "true" } },
    { credits: { ...credits, balance: 1 } },
    { credits: { ...credits, _meta: { redacted: true } } }
  ])
    assert.equal(inspectorLimits({ ...limits, ...patch }, session), undefined)

  for (const patch of [
    { id: "" },
    { usedPercent: "45" },
    { usedPercent: Infinity },
    { usedPercent: NaN },
    { durationMinutes: -1 },
    { durationMinutes: null },
    { resetsAt: "2025-02-30T00:00:00Z" },
    { resetsAt: 1_761_001_200 },
    { resetsAt: "2025-10-20T23:00:00" },
    { private: true }
  ]) {
    const windows = [primary, { ...weekly, ...patch }]
    assert.equal(inspectorLimits({ ...limits, windows }, session), undefined)
  }
})

test("display fields cannot carry arbitrary text, secrets, URLs, paths or account identifiers", () => {
  for (const value of [
    "/tmp/project",
    "https://example.org",
    "user@example.org",
    session.account,
    "sk-test-key",
    "arbitrary detail",
    "Weekly limit\nraw output",
    "x".repeat(1_048_576)
  ]) {
    const categories = [{ ...messages, name: value }]
    const windows = [{ ...weekly, label: value }]
    const mcpTools = [{ ...linear, name: "mcp__linear__" + value }]
    assert.equal(inspectorContext({ ...context, categories }), undefined)
    assert.equal(inspectorContext({ ...context, mcpTools }), undefined)
    assert.equal(
      inspectorContext({ ...context, mcpTools: [{ ...linear, serverName: value }] }),
      undefined
    )
    assert.equal(inspectorLimits({ ...limits, plan: value }, session), undefined)
    assert.equal(inspectorLimits({ ...limits, windows }, session), undefined)
    assert.equal(
      inspectorLimits({ ...limits, credits: { ...credits, balance: value } }, session),
      undefined
    )
  }
})

test("oversized tables fail closed and discarded response fields cannot inflate the reader payload", () => {
  const windows = Array.from({ length: 4096 }, (_, i) => ({
    id: "window-" + i,
    label: i + 1 + "-hour limit",
    usedPercent: 5
  }))
  assert.equal(inspectorLimits({ ...limits, windows }, session), undefined)
  const mcpTools = Array.from({ length: 4096 }, () => ({ ...linear }))
  assert.equal(inspectorContext({ ...context, mcpTools }), undefined)
  const detail = "🔒".repeat(1_048_576)
  const projected = {
    context: inspectorContext({ ...context, model: detail }),
    limits: inspectorLimits({ ...limits, detail }, session)
  }
  assert.equal(projected.context.total, 220_000)
  assert.equal(projected.limits.plan, "plus")
  assert.ok(Buffer.byteLength(JSON.stringify(projected)) < 1024)
})

test("the Harness inspector rejects sub-token context capacities before computing percentages", () => {
  for (const size of [0.25, 1e-30, Number.MIN_VALUE]) {
    assert.equal(contextSummary({ used: 5, size }), undefined)
    assert.equal(availableContext({ ...context, maxTokens: size }), undefined)
  }
})
