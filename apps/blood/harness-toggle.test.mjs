import assert from "node:assert/strict"
import { test } from "node:test"

import { mergeSyncEntries } from "../../packages/sync/src/entries.ts"
import { revision, toggleHarness } from "./harness-toggle.mjs"

function stamp(wallMs, counter = 0, deviceId = "phone") {
  return { wallMs, counter, deviceId }
}

function preference(fields = {}) {
  return {
    key: "codex",
    value: { enabled: true, installed: true, ...fields },
    timestamp: stamp(10)
  }
}

function preferences(...entries) {
  return { namespace: "harnesses", entries }
}

function request(entry, enabled = false) {
  return { id: entry.key, enabled, revision: revision(entry) }
}

function fixture(document, respond) {
  const reads = []
  const writes = []

  async function get(route) {
    reads.push(route)
    return document
  }

  async function put(route, payload) {
    writes.push([route, structuredClone(payload)])
    if (respond) return respond(payload.entries[0])
    const { merged } = mergeSyncEntries(document.entries, payload.entries)
    document = preferences(...merged)
    return structuredClone(document)
  }

  function toggle(change, deviceId = "blood") {
    return toggleHarness({ get, put, deviceId, request: change, now: () => 100 })
  }

  return { toggle, reads, writes }
}

async function blocked(document, change, reason = /installed harness/) {
  const api = fixture(document)
  await assert.rejects(api.toggle(change), reason)
  assert.deepEqual(api.writes, [])
}

test("disable keeps the installation and sends only the original global preference", async () => {
  const current = preference({
    name: "Codex CLI",
    symbolName: "chevron.left.forwardslash.chevron.right",
    uninstall: false,
    metadata: { priority: 2, labels: ["a", "b"] }
  })
  const other = { ...preference(), key: "pi", timestamp: stamp(200, 4) }
  const removed = { key: "custom:old", deleted: true, value: null, timestamp: stamp(200, 7) }
  const original = preferences(removed, current, other)
  const snapshot = structuredClone(original)
  const api = fixture(original)

  const saved = await api.toggle(request(current))
  const expected = {
    key: "codex",
    value: { ...snapshot.entries[1].value, enabled: false },
    timestamp: { wallMs: 200, counter: 8, deviceId: "blood" }
  }
  assert.deepEqual(api.reads, ["sync/harnesses"])
  assert.deepEqual(api.writes, [["sync/harnesses", { entries: [expected] }]])
  assert.deepEqual(original, snapshot)
  assert.deepEqual(saved, {
    id: "codex",
    enabled: false,
    changed: true,
    revision: revision(expected)
  })
})

test("enabling a minimal installed row sets uninstall to false and accepts a retry", async () => {
  const current = { ...preference({ enabled: false }), deleted: false, timestamp: stamp(80, 9) }
  const api = fixture(preferences(current))
  const saved = await api.toggle(request(current, true))
  const expected = {
    key: "codex",
    value: { enabled: true, installed: true, uninstall: false },
    timestamp: { wallMs: 100, counter: 0, deviceId: "blood" }
  }
  assert.deepEqual(api.writes, [["sync/harnesses", { entries: [expected] }]])

  const retry = await api.toggle({ id: "codex", enabled: true, revision: saved.revision })
  assert.deepEqual(retry, { ...saved, changed: false })
  assert.deepEqual(api.reads, ["sync/harnesses", "sync/harnesses"])
  assert.equal(api.writes.length, 1)
})

test("matching intent is read-only even when object fields are reordered", async () => {
  const shown = preference({ name: "Private name", extra: { x: 1, y: 2 } })
  const current = {
    key: "codex",
    timestamp: { deviceId: "phone", counter: 0, wallMs: 10 },
    value: { extra: { y: 2, x: 1 }, name: "Private name", installed: true, enabled: true }
  }
  const api = fixture(preferences(current))
  const change = request(shown, true)
  assert.equal(typeof change.revision, "string")
  assert.doesNotMatch(change.revision, /Private name|codex|phone/)
  assert.deepEqual(await api.toggle(change), { ...change, changed: false })
  assert.deepEqual(api.writes, [])
})

test("a stale revision conflicts even if the new preference already matches", async () => {
  const shown = preference({ name: "Saved", metadata: { order: [1, 2] } })
  const change = request(shown)
  for (const current of [
    preference({ ...shown.value, enabled: false }),
    preference({ ...shown.value, name: "New" }),
    preference({ ...shown.value, uninstall: false }),
    preference({ ...shown.value, metadata: { order: [2, 1] } }),
    { ...shown, timestamp: stamp(11) },
    { ...shown, timestamp: stamp(10, 1) },
    { ...shown, timestamp: stamp(10, 0, "mac") }
  ])
    await blocked(preferences(current), change, /changed/)

  const another = { ...shown, key: "pi" }
  await blocked(preferences(another), { ...change, id: "pi" }, /changed/)
})

test("invalid requests, custom IDs and invalid devices never reach the transport", async () => {
  const current = preference()
  const api = fixture(preferences(current))
  const change = request(current)
  for (const invalid of [
    null,
    { ...change, id: "" },
    { ...change, id: "custom:agent" },
    { ...change, id: "code*" },
    { ...change, enabled: 0 },
    { ...change, enabled: "false" },
    { ...change, revision: "" },
    { ...change, revision: 1 },
    { ...change, installed: false }
  ])
    await assert.rejects(api.toggle(invalid), /request/)
  for (const device of [null, 1, "", " ", "bad\nname"])
    await assert.rejects(api.toggle(change, device), /request/)
  assert.deepEqual(api.reads, [])
  assert.deepEqual(api.writes, [])
})

test("an empty, malformed, wrong or ambiguous namespace cannot identify a target", async () => {
  const current = preference()
  const alias = { ...current, key: "CODEX" }
  for (const document of [
    null,
    preferences(),
    { entries: [current] },
    { namespace: "harness-readiness", entries: [current] },
    { namespace: "harnesses", entries: {} },
    preferences(null, current),
    preferences({ ...current, key: "other" }),
    preferences(alias),
    preferences(current, current),
    preferences(alias, current),
    preferences(current, { ...alias, deleted: true }),
    preferences({ ...current, deleted: true }),
    preferences({ ...current, deleted: null }),
    preferences({ ...current, deleted: "false" }),
    preferences({ ...current, deleted: 0 })
  ])
    await blocked(document, request(current))
})

test("malformed global flags, legacy absence and uninstall directives stay untouched", async () => {
  for (const value of [
    null,
    [],
    { global: { enabled: false, installed: true } },
    { installed: true },
    { enabled: false },
    { enabled: "false", installed: true },
    { enabled: false, installed: 1 },
    { enabled: false, installed: false },
    { enabled: false, installed: false, uninstall: true },
    { enabled: false, installed: true, uninstall: true },
    { enabled: false, installed: true, uninstall: null },
    { enabled: false, installed: true, uninstall: 0 },
    { enabled: false, installed: true, uninstall: "false" },
    { enabled: false, installed: true, name: 1 },
    { enabled: false, installed: true, symbolName: [] }
  ]) {
    const current = { ...preference(), value }
    await blocked(preferences(current), request(current, true))
  }
})

test("all namespace clocks must be safe and the next counter must be representable", async () => {
  const current = preference()
  const change = request(current)
  const other = { key: "old", deleted: true, value: null }
  for (const timestamp of [
    null,
    {},
    stamp(-1),
    stamp(1.5),
    stamp(Number.MAX_SAFE_INTEGER + 1),
    stamp(10, -1),
    stamp(10, 1.5),
    stamp(10, Number.MAX_SAFE_INTEGER + 1),
    stamp(10, 0, ""),
    stamp(10, 0, 7)
  ])
    await blocked(preferences(current, { ...other, timestamp }), change)

  const exhausted = { ...other, timestamp: stamp(100, Number.MAX_SAFE_INTEGER) }
  await blocked(preferences(current, exhausted), change, /timestamp/)
})

test("a PUT must confirm the exact value and timestamp once in the merged namespace", async () => {
  const current = preference({ name: "Codex" })
  for (const respond of [
    () => undefined,
    () => preferences(),
    () => preferences(current),
    (sent) => ({ merged: [sent], changed: [sent] }),
    (sent) => ({ namespace: "other", entries: [sent] }),
    (sent) => preferences(sent, sent),
    (sent) => preferences(sent, { ...sent, key: "CODEX" }),
    (sent) => preferences({ ...sent, key: "other" }),
    (sent) => preferences({ ...sent, deleted: true }),
    (sent) => preferences({ ...sent, value: { ...sent.value, enabled: true } }),
    (sent) => preferences({ ...sent, value: { ...sent.value, installed: false } }),
    (sent) => preferences({ ...sent, value: { ...sent.value, uninstall: true } }),
    (sent) => preferences({ ...sent, value: { ...sent.value, name: "Changed" } }),
    (sent) => preferences({ ...sent, timestamp: stamp(100, 0, "someone-else") }),
    (sent) => preferences({ ...sent, timestamp: stamp(100, 1, "blood") })
  ]) {
    const api = fixture(preferences(current), respond)
    await assert.rejects(api.toggle(request(current)), /confirm/)
    assert.equal(api.writes.length, 1)
  }
})

test("overlapping changes are refused and a failed PUT releases the writer", async () => {
  const current = preference()
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const first = fixture(preferences(current), () => {
    started.resolve()
    return gate.promise
  })
  const other = { ...current, key: "pi" }
  const second = fixture(preferences(other))
  const failure = new Error("Lost receipt")
  const pending = assert.rejects(first.toggle(request(current)), failure)
  await started.promise
  try {
    await assert.rejects(second.toggle(request(other)), /in progress/)
    assert.deepEqual(second.reads, [])
    assert.deepEqual(second.writes, [])
  } finally {
    gate.reject(failure)
    await pending
  }
  assert.equal(first.writes.length, 1)
  assert.equal((await second.toggle(request(other))).changed, true)
})
