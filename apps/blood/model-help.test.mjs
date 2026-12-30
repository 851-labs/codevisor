import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { modelHelp } from "./model-help.mjs"
import { worktreeModels } from "./worktree-models.mjs"

function pending(state = "unauthenticated", id = "codex", name = "Codex") {
  return {
    harness: {
      id,
      name,
      source: "registry",
      enabled: false,
      desiredEnabled: true,
      auth: {
        state,
        activeAccountId: "private-client",
        accounts: ["private-account"],
        message: "private-reason"
      },
      readiness: { state: "ready", path: "/private/example" }
    },
    configOptions: []
  }
}

function available() {
  const row = pending("authenticated")
  row.harness.enabled = true
  row.configOptions.push({
    id: "model",
    currentValue: "lite",
    options: [{ value: "lite", name: "Lite" }]
  })
  return row
}

const help = (reason) => ({ id: "codex", name: "Codex", reason })

for (const [state, reason] of Object.entries({
  unauthenticated: "sign-in",
  expired: "sign-in",
  checking: "checking",
  unavailable: "unavailable",
  error: "unavailable",
  notRequired: "unavailable",
  authenticated: "unavailable"
})) {
  test("an installed provider reports " + state + " without account details", () => {
    assert.deepEqual(modelHelp({ harnesses: [pending(state)] }, []), [help(reason)])
  })
}

test("an inspection timeout offers recovery without restoring stale model choices", () => {
  const row = { ...available(), inspectionFailed: true }
  assert.deepEqual(modelHelp({ harnesses: [row] }, []), [help("inspection")])
  assert.deepEqual(modelHelp({ harnesses: [row] }, [{ id: "codex" }]), [])
})

test("account shortcuts exclude conflicted identities and hidden, intentionally disabled or foreign providers", () => {
  for (const amend of [
    (row) => (row.harness.name = "private@example.net"),
    (row) => (row.harness.source = "custom"),
    (row) => (row.harness.id = "unregistered"),
    (row) => (row.harness.id = "../codex"),
    (row) => (row.harness.desiredEnabled = false),
    (row) => delete row.harness.desiredEnabled,
    (row) => (row.harness.disabled = true),
    (row) => (row.harness.blocked = true),
    (row) => (row.harness.enabled = 1),
    (row) => (row.harness.readiness.state = "unavailable"),
    (row) => (row.harness.hidden = true),
    (row) => (row.harness.auth.private = true),
    (row) => (row.harness._meta = { visibility: "private" }),
    (row) => (row.configOptions = [{ id: "model" }]),
    (row) => (row.private = true)
  ]) {
    const row = pending()
    amend(row)
    assert.deepEqual(modelHelp({ harnesses: [row] }, []), [], String(amend))
  }
  assert.deepEqual(modelHelp({ harnesses: [pending(), pending("checking", "CODEX")] }, []), [])
  assert.deepEqual(modelHelp({ private: true, harnesses: [pending()] }, []), [])
  assert.deepEqual(modelHelp({ harnesses: [null, { harness: {} }] }, []), [])
})

function lookup(rows, mode = "interactive") {
  const requests = []
  const options = {
    mode,
    projects: { settings: { refresh() {} } },
    checkMachine: async () => requests.push("verify"),
    get: async (path) => {
      requests.push(path)
      return { harnesses: rows }
    }
  }
  const { open } = worktreeModels(options)
  async function refresh() {
    if (mode === "interactive") assert.equal((await open("@models-refresh")).waiting, true)
    await setImmediate()
    return open("@models")
  }
  return { open, requests, refresh }
}

test("an explicit model refresh recovers after sign-in without exposing or selecting pending models", async () => {
  const rows = [pending()]
  const { open, refresh, requests } = lookup(rows)
  assert.equal((await open("@models")).ok, false)
  assert.deepEqual(requests, [])
  assert.deepEqual(await refresh(), {
    route: "@models",
    ok: true,
    catalog: [],
    model_help: [help("sign-in")]
  })
  rows.push(available())
  rows[0] = pending("checking", "claude-code", "Claude Code")
  const reply = await refresh()
  assert.deepEqual(reply.model_help, [
    { id: "claude-code", name: "Claude Code", reason: "checking" }
  ])
  assert.equal(reply.catalog.length, 1)
  assert.equal(reply.catalog[0].id, "codex")
  assert.equal(reply.catalog[0].models[0].id, "lite")
  assert.doesNotMatch(JSON.stringify(reply), /private/)
  rows.shift()
  assert.equal((await refresh()).model_help, undefined)
  assert.deepEqual(requests, [
    "capabilities",
    "verify",
    "capabilities",
    "verify",
    "capabilities",
    "verify"
  ])
})

test("timed out cached inspections cannot count as available models", async () => {
  const row = { ...available(), inspectionFailed: true }
  const { refresh } = lookup([row])
  assert.deepEqual(await refresh(), {
    route: "@models",
    ok: true,
    catalog: [],
    model_help: [help("inspection")]
  })
})

test("browsing cannot initiate discovery or reach provider recovery", async () => {
  const { open, requests } = lookup([pending()], "read-only")
  for (const request of ["@models-refresh", "@models"])
    await assert.rejects(open(request), /Unavailable/)
  assert.deepEqual(requests, [])
})

test("worktree catalog discovery does not offer installed account routes", async () => {
  const { refresh } = lookup([pending()], "")
  assert.deepEqual(await refresh(), { route: "@models", ok: true, catalog: [] })
})

test("a model refresh started by account management is announced once after the last panel completes", async () => {
  const calls = []
  const models = worktreeModels({
    mode: "interactive",
    checkMachine: async () => {},
    projects: {
      settings: {
        refresh() {
          calls.push("invalidate")
        }
      }
    },
    get: async (path) => {
      calls.push(path)
      return { harnesses: [available()] }
    }
  })
  const handle = models.panel(async (reply) => reply)
  const done = {
    route: "@settings-panel",
    ok: true,
    panel: { tab: "harnesses", title: "Accounts" }
  }
  const loading = { route: done.route, ok: true, waiting: true }
  const signing = { ...done, panel: { auth_pending: true } }
  assert.deepEqual(await handle(done), done)
  models.refresh()
  const rejected = { route: done.route, ok: false }
  assert.deepEqual(await handle(rejected), rejected)
  assert.deepEqual(await handle(loading), loading)
  assert.deepEqual(await handle(signing), signing)
  assert.deepEqual(await handle(done), { ...done, models_changed: true })
  assert.deepEqual(await handle(done), done)
  assert.equal((await models.open("@models")).catalog[0].id, "codex")
  assert.deepEqual(calls, ["invalidate", "capabilities"])
})
