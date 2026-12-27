import assert from "node:assert/strict"
import { test } from "node:test"

import { serverPreferences } from "./server-preferences.mjs"

const defaults = { retention: "30-days", analytics: "unset", crash_reports: "unset" }

function settings(...entries) {
  return { namespace: "settings", entries }
}

function stamp(wallMs = 10, counter = 0, deviceId = "test-device") {
  return { wallMs, counter, deviceId }
}

function entry(key, value, fields = {}) {
  return { key, value, timestamp: stamp(), ...fields }
}

function tombstone(key, value = null) {
  return entry(key, value, { deleted: true })
}

function rejected(payload) {
  assert.throws(() => serverPreferences(payload), redacted)
}

function redacted(error) {
  assert.equal(error.constructor, Error)
  assert.equal(error.message, "Invalid server preferences")
  assert.equal(error.cause, undefined)
  assert.deepEqual(Object.keys(error), [])
  return true
}

test("only the three display choices leave the settings document", () => {
  const payload = settings(
    entry("shareCrashReports", false, { deleted: false }),
    entry("updateChannel", "alpha"),
    entry("archivedChatRetention", "90-days"),
    entry("future", { shareAnalytics: false, details: ["private-value"] }),
    entry("shareAnalytics", true, { timestamp: stamp(0, 0, "private-device") })
  )
  const original = structuredClone(payload)

  assert.deepEqual(serverPreferences(payload), {
    retention: "90-days",
    analytics: "on",
    crash_reports: "off"
  })
  assert.deepEqual(payload, original)
})

test("missing choices default independently and all four retention values are accepted", () => {
  assert.deepEqual(serverPreferences(settings()), defaults)

  for (const retention of ["7-days", "30-days", "90-days", "never"]) {
    const payload = settings(entry("archivedChatRetention", retention))
    assert.deepEqual(serverPreferences(payload), { ...defaults, retention })
  }

  const payload = settings(entry("shareCrashReports", true), entry("shareAnalytics", false))
  assert.deepEqual(serverPreferences(payload), {
    ...defaults,
    analytics: "off",
    crash_reports: "on"
  })
})

test("deletion hides both null and retained values without changing live choices", () => {
  const payload = settings(
    tombstone("archivedChatRetention", "never"),
    tombstone("shareAnalytics"),
    entry("shareCrashReports", true)
  )
  assert.deepEqual(serverPreferences(payload), { ...defaults, crash_reports: "on" })

  const removed = settings(tombstone("archivedChatRetention"), tombstone("shareCrashReports", true))
  assert.deepEqual(serverPreferences(removed), defaults)
})

test("unrelated names and opaque values cannot impersonate supported keys", () => {
  const payload = settings(
    entry("analytics", true),
    entry("crash_reports", false),
    entry("retention", "never"),
    entry("shareAnalytics.enabled", true),
    entry("__proto__", { retention: "7-days" }),
    entry("constructor", ["private-value"]),
    tombstone("theme")
  )
  assert.deepEqual(serverPreferences(payload), defaults)
})

test("a duplicate is ambiguous even with identical values, different clocks or deletions", () => {
  const retention = entry("archivedChatRetention", "7-days")
  const analytics = entry("shareAnalytics", false)
  const newer = entry("shareAnalytics", true, { timestamp: stamp(11) })
  const reports = entry("shareCrashReports", true)
  const removed = tombstone("shareCrashReports")

  rejected(settings(retention, retention))
  rejected(settings(analytics, newer))
  rejected(settings(removed, reports))
  rejected(settings(reports, removed))
  rejected(settings(removed, removed))
})

test("live values must be exact retention strings or privacy booleans", () => {
  for (const value of [null, false, 7, "7", "Never", "7-days ", "private-value", ["never"], {}]) {
    rejected(settings(entry("archivedChatRetention", value)))
  }
  for (const key of ["shareAnalytics", "shareCrashReports"]) {
    for (const value of [null, 0, 1, "false", "on", "unset", [true], { enabled: true }]) {
      rejected(settings(entry("archivedChatRetention", "never"), entry(key, value)))
    }
  }
})

test("malformed documents cannot appear to be empty settings", () => {
  for (const payload of [
    undefined,
    null,
    "private-payload",
    [],
    { entries: [] },
    { namespace: "private-namespace", entries: [] },
    { namespace: "settings" },
    { namespace: "settings", entries: {} },
    { namespace: "settings", entries: Array(1) },
    Object.create(settings())
  ]) {
    rejected(payload)
  }
})

test("each sync entry requires a key, value, clock and an optional boolean deletion flag", () => {
  const live = entry("shareAnalytics", true)
  for (const invalid of [
    null,
    [],
    {},
    { key: "shareCrashReports", timestamp: stamp() },
    { key: "archivedChatRetention", deleted: true, timestamp: stamp() },
    { key: "shareCrashReports", value: true },
    entry(["shareCrashReports"], true),
    entry("", false),
    entry("shareCrashReports ", true),
    entry("private\nkey", null),
    entry("theme", undefined),
    entry("theme", "dark", { deleted: null }),
    entry("shareCrashReports", false, { deleted: 0 }),
    entry("shareCrashReports", true, { deleted: "false" })
  ]) {
    rejected(settings(live, invalid))
  }
})

test("even unrelated entries and tombstones need complete, safe sync timestamps", () => {
  for (const timestamp of [
    null,
    [],
    { wallMs: 10, counter: 0 },
    stamp(-1),
    stamp(1.5),
    stamp(Number.MAX_SAFE_INTEGER + 1),
    stamp(10, -1),
    stamp(10, "0"),
    stamp(10, Number.MAX_SAFE_INTEGER + 1),
    stamp(10, 0, ""),
    stamp(10, 0, 5),
    stamp(10, 0, "private\ndevice")
  ]) {
    rejected(settings(entry("theme", "dark", { timestamp })))
    rejected(settings({ ...tombstone("shareAnalytics"), timestamp }))
  }
})

test("a full document is scanned through its last entry and overflow is rejected", () => {
  const unrelated = Array.from({ length: 253 }, (_, index) => entry("other-" + index, null))
  const choices = [
    entry("shareAnalytics", false),
    entry("archivedChatRetention", "never"),
    entry("shareCrashReports", true)
  ]
  const full = settings(...unrelated, ...choices)
  assert.deepEqual(serverPreferences(full), {
    retention: "never",
    analytics: "off",
    crash_reports: "on"
  })

  rejected(settings(...choices, ...unrelated.slice(1), tombstone("shareAnalytics")))
  rejected(settings(...full.entries, entry("extra", true)))
})

test("keys and device IDs accept 256 characters and reject longer identifiers", () => {
  const limit = "x".repeat(256)
  const valid = entry(limit, null, { timestamp: stamp(1, 2, limit) })
  assert.deepEqual(serverPreferences(settings(valid)), defaults)
  rejected(settings({ ...valid, key: limit + "x" }))
  rejected(settings({ ...valid, timestamp: stamp(1, 2, limit + "x") }))
})

test("computed fields cannot run or disclose their error during projection", () => {
  let reads = 0
  function read() {
    reads++
    throw new Error("private-value")
  }

  const choice = entry("shareAnalytics", true)
  Object.defineProperty(choice, "value", { get: read })
  rejected(settings(choice))
  rejected(new Proxy(settings(), { getPrototypeOf: read }))
  assert.equal(reads, 0)
})
