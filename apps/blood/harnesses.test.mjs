import assert from "node:assert/strict"
import { test } from "node:test"

import { projectHarnesses } from "./harnesses.mjs"

const serverId = "worktree-1"

function preference(key, fields = {}) {
  return {
    key,
    value: { enabled: true, installed: true, ...fields },
    timestamp: { wallMs: 10, counter: 0, deviceId: "phone" }
  }
}

function report(key, ...harnesses) {
  return {
    key,
    value: { harnesses },
    timestamp: { wallMs: 20, counter: 0, deviceId: key }
  }
}

function preferences(...entries) {
  return { namespace: "harnesses", entries }
}

function readiness(...entries) {
  return { namespace: "harness-readiness", entries }
}

test("only this server supplies names and readiness, leaving both inputs intact", () => {
  const settings = preferences(
    preference("gemini"),
    preference("codex", { name: "Codex", uninstall: false }),
    preference("claude-code", { enabled: false })
  )
  const reports = readiness(
    report(
      "other",
      { id: "gemini", state: "ready", name: "Remote" },
      { id: "codex", state: "blocked" }
    ),
    report(
      serverId,
      {
        id: "codex",
        name: " Codex CLI ",
        symbolName: "terminal",
        state: "ready",
        installed: true,
        authRequired: true,
        needsSignIn: false,
        canUninstall: true
      },
      { id: "claude-code", state: "ready", installed: true },
      { id: "amp", state: "ready", installed: true }
    )
  )
  const original = structuredClone([settings, reports])

  assert.deepEqual(projectHarnesses(serverId, settings, reports), [
    {
      id: "claude-code",
      name: "Claude Code",
      enabled: false,
      installed: true,
      status: "Disabled",
      ready: false
    },
    {
      id: "codex",
      name: "Codex CLI",
      enabled: true,
      installed: true,
      status: "Ready",
      ready: true
    },
    {
      id: "gemini",
      name: "Gemini CLI",
      enabled: true,
      installed: true,
      status: "No report",
      ready: false
    }
  ])
  assert.deepEqual([settings, reports], original)
})

test("discovery cannot create a setting, revive a deletion or override an uninstall", () => {
  const settings = preferences(
    preference("absent", { installed: false }),
    preference("removed", { installed: false, uninstall: true }),
    preference("pending", { uninstall: true }),
    preference("removing"),
    { ...preference("deleted"), deleted: true }
  )
  const reports = readiness(
    report(
      serverId,
      { id: "new", installed: true, state: "ready" },
      { id: "absent", installed: true, state: "ready" },
      { id: "deleted", installed: true, state: "ready" },
      { id: "removed", installed: true, state: "ready" },
      { id: "pending", installed: true, state: "ready" },
      { id: "removing", installed: true, state: "uninstalling" }
    )
  )
  assert.deepEqual(projectHarnesses(serverId, settings, reports), [])
  assert.deepEqual(projectHarnesses(serverId, preferences(), reports), [])
})

test("local state selects only fixed labels and never exposes diagnostics", () => {
  const settings = preferences(preference("codex"))
  for (const [fields, status] of [
    [{ state: "signInRequired", needsSignIn: true }, "Needs sign-in"],
    [{ state: "signInRequired", reason: "private auth error" }, "Couldn’t check sign-in"],
    [{ state: "blocked", needsSignIn: true, reason: "private failure" }, "Needs attention"],
    [{ state: "installing", installed: false }, "Installing…"],
    [{ state: "notInstalled", installed: false, reason: "private path" }, "Waiting to install"],
    [{ state: "disabled" }, "Syncing…"],
    [{ state: "private unknown state" }, "Syncing…"],
    [{ state: "ready", installed: false }, "No report"],
    [{ state: "ready", needsSignIn: true }, "No report"],
    [{ state: 1, name: "Invalid" }, "No report"]
  ]) {
    const row = { id: "codex", version: "private version", detail: "private detail", ...fields }
    assert.deepEqual(projectHarnesses(serverId, settings, readiness(report(serverId, row))), [
      { id: "codex", name: "Codex", enabled: true, installed: true, status, ready: false }
    ])
  }
})

test("missing, deleted or ambiguous server reports leave the managed preference intact", () => {
  const settings = preferences(preference("codex", { name: "Saved" }))
  const row = { id: "codex", name: "Unverified", state: "ready" }
  const local = report(serverId, row)
  const alias = report(serverId.toUpperCase(), row)
  for (const reports of [
    null,
    { namespace: "harnesses", entries: [local] },
    { namespace: "harness-readiness", entries: {} },
    readiness({ key: serverId, value: { harnesses: {} } }),
    readiness({ ...local, deleted: true }),
    readiness({ ...local, key: "other" }),
    readiness(alias),
    readiness(local, local),
    readiness(local, alias)
  ]) {
    assert.deepEqual(projectHarnesses(serverId, settings, reports), [
      {
        id: "codex",
        name: "Saved",
        enabled: true,
        installed: true,
        status: "No report",
        ready: false
      }
    ])
  }
})

test("duplicates and case conflicts cannot select a preference or a local harness by order", () => {
  const settings = preferences(
    preference("codex"),
    preference("CODEX", { enabled: false }),
    preference("amp"),
    preference("amp", { installed: false, uninstall: true }),
    preference("pi"),
    preference("cursor"),
    preference("goose"),
    preference("opencode")
  )
  const reports = readiness(
    report(
      serverId,
      { id: "pi", state: "ready" },
      { id: "pi", state: "blocked" },
      { id: "cursor", state: "ready" },
      { id: "CURSOR", state: "disabled" },
      { id: "Goose", state: "ready" },
      { id: "opencode", state: "ready" }
    )
  )
  assert.deepEqual(projectHarnesses(serverId, settings, reports), [
    {
      id: "opencode",
      name: "OpenCode",
      enabled: true,
      installed: true,
      status: "Ready",
      ready: true
    }
  ])
})

test("invalid identities and malformed sync values cannot supply settings", () => {
  const invalid = [null, 7, "", "bad/id", "has.dot", "line\nbreak", "custom:agent", "x".repeat(129)]
  const settings = preferences(preference("codex"))
  for (const id of invalid) assert.deepEqual(projectHarnesses(id, settings, readiness()), [])
  for (const input of [null, settings.entries, { ...settings, namespace: "other" }])
    assert.deepEqual(projectHarnesses(serverId, input, readiness()), [])

  const malformed = preferences(
    null,
    ...invalid.map((id) => preference(id)),
    { key: "empty", value: null },
    preference("enabled", { enabled: "false" }),
    preference("installed", { installed: 1 }),
    preference("uninstall", { uninstall: "false" }),
    { ...preference("deleted"), deleted: 0 }
  )
  assert.deepEqual(projectHarnesses(serverId, malformed, readiness()), [])
})

test("settings keep natural order across local renames and reject unsafe names", () => {
  const settings = preferences(
    preference("ten", { name: "Agent 10" }),
    preference("some-acp_bot", { name: "x".repeat(257) }),
    preference("two", { name: "Agent 2" })
  )
  const reports = readiness(
    report(
      serverId,
      { id: "two", name: "Zebra", state: "ready" },
      { id: "ten", name: "Agent\nprivate", state: "ready" },
      { id: "some-acp_bot", name: "\u202eHidden", state: "ready" }
    )
  )
  const result = projectHarnesses(serverId, settings, reports)
  assert.deepEqual(
    result.map((row) => row.name),
    ["Zebra", "Agent 10", "Some Acp Bot"]
  )
})
