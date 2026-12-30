import assert from "node:assert/strict"
import { test } from "node:test"

import { accountFixture } from "./settings-account-fixture.mjs"
import { click, line, load, open, rejected, start, finish } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"
import { settingsTransport } from "./settings-transport.mjs"

const root = { ...open, tab: "harnesses" }
const target = { ...root, harness: "codex" }
const catalog = "harnesses?include=lifecycle"
const accounts = "harnesses/codex/accounts"
const bundle = "harnesses/codex/bundled-app"

function fixture(options = {}, id = "codex", name = "Codex") {
  const f = accountFixture(id, name)
  f.info.platform = "darwin"
  f.harness.settings = { global: { installed: true, enabled: true } }
  f.reads = []
  f.read = (path) => f.get(path)
  f.service = settingsTransport({
    mode: "interactive",
    live: true,
    info: f.info,
    signal: new AbortController().signal,
    record: { port: 0 },
    checkedRead(path) {
      f.reads.push(path)
      if (path === bundle) return {}
      return f.read(path)
    },
    checkMachine() {
      f.writes.push("write")
      throw new Error("Unexpected write")
    },
    refresh: () => f.refresh(),
    ...options
  })
  return f
}

test("a picker target opens local Accounts and Back reloads details then the main roster", async () => {
  const f = fixture()
  const page = await load(f.service, target)
  assert.equal(page.title, "Codex Accounts")
  assert.equal(page.groups[0].rows[0].title, "Personal")
  assert.equal(page.back, true)
  assert.deepEqual(f.reads, [catalog, catalog, "info", catalog, accounts])
  assert.doesNotMatch(JSON.stringify(page), /synthetic|local-account/)

  f.harness.readiness.version = "2.0"
  const details = await load(f.service, click(page, 0))
  assert.equal(details.title, "Codex")
  assert.equal(details.groups[0].rows.find((row) => row.title === "Version").value, "2.0")
  f.harness.name = "Updated Codex"
  const roster = await load(f.service, click(details, 0))
  assert.equal(roster.title, "Harnesses")
  assert.equal(roster.groups[0].rows[0].title, "Updated Codex")
  assert.equal(roster.back, false)
  assert.deepEqual(f.writes, [])
  assert.equal(f.refreshes, 0)
})

test("targeted switches are rejected and ordinary refresh accepts a new executable version", async () => {
  const f = fixture()
  f.rows.push({ ...f.row, id: "work", label: "Work", isActive: false, authState: "authenticated" })
  const page = await load(f.service, target)
  const work = page.groups[0].rows.find((row) => row.title === "Work")
  const use = work.actions.find((action) => action.title === "Use")
  assert.ok(use.confirm)
  const switchAccount = click(page, use.id, { confirmed: true, harness: "codex" })
  assert.deepEqual(f.service(line(switchAccount)), rejected)

  f.harness.readiness.version = "2.0"
  f.rows[1].label = "Updated"
  const refresh = page.actions.find((action) => action.title === "Refresh")
  const updated = await load(f.service, click(page, refresh.id))
  assert.ok(updated.groups[0].rows.some((row) => row.title === "Updated"))
  assert.deepEqual(f.writes, [])
})

test("OpenCode opens profiles without looking up provider credentials", async () => {
  const f = fixture({}, "opencode", "OpenCode")
  const page = await load(f.service, { ...target, harness: "opencode" })
  assert.equal(page.groups[0].title, "Profiles")
  assert.ok(page.groups[0].rows[0].actions.some((action) => action.title === "Providers"))
  assert.deepEqual(
    f.reads.filter((path) => path.startsWith("harnesses/")),
    ["harnesses/opencode/accounts"]
  )
  assert.deepEqual(f.writes, [])
})

test("only an installed interactive client can target a harness, even in a writable worktree", () => {
  for (const options of [
    { mode: "read-only" },
    { mode: undefined, live: false },
    { mode: undefined, live: true },
    { mode: undefined, live: true, manageHarnesses: true }
  ]) {
    const f = fixture(options)
    assert.deepEqual(f.service(line(target)), rejected)
    assert.deepEqual(f.reads, [])
    assert.deepEqual(f.writes, [])
  }
})

test("invalid and mixed targets leave the current job and page token usable", async () => {
  const f = fixture()
  const task = start(f.service, root)
  assert.deepEqual(f.service(line({ task, harness: "codex" })), rejected)
  const roster = await finish(f.service, task)
  const details = click(roster, roster.groups[0].rows[0].actions[0].id)
  for (const input of [
    ...[null, "", "Codex", "unknown", "../codex", ["codex"], 1].map((harness) => ({
      ...target,
      harness
    })),
    { ...target, tab: "skills" },
    { ...target, confirmed: true },
    { ...target, fields: [{ key: "answer", value: "private" }] },
    { ...target, action: 1 },
    { ...target, token: roster.token },
    { ...details, harness: "codex" }
  ])
    assert.deepEqual(f.service(line(input)), rejected)
  assert.deepEqual(f.reads, [catalog])
  assert.equal((await load(f.service, details)).title, "Codex")
  assert.deepEqual(f.writes, [])
})

test("unavailable accounts and Pi show details without probing accounts or provider credentials", async () => {
  for (const overrides of [
    { auth: undefined },
    { readiness: { state: "unavailable" } },
    { lifecycle: { phase: "installing" } },
    { settings: { global: { installed: false, enabled: false } }, desiredEnabled: false },
    { id: "pi", name: "Pi" }
  ]) {
    const f = fixture()
    Object.assign(f.harness, overrides)
    const page = await load(f.service, { ...target, harness: f.harness.id })
    assert.equal(page.title, f.harness.name)
    assert.match(page.note, /accounts|providers/i)
    assert.ok(f.reads.every((path) => path === catalog || path === bundle))
    assert.deepEqual(f.writes, [])
  }
})

test("missing or renamed targets return the current roster without opening a replacement", async () => {
  for (const change of ["missing", "renamed"]) {
    const f = fixture()
    f.read = (path) => {
      if (change === "missing") return []
      if (f.reads.length > 1) f.harness.name = "Replacement"
      return f.get(path)
    }
    const page = await load(f.service, target)
    assert.equal(page.title, "Harnesses")
    assert.match(page.note, /harness/i)
    if (change === "renamed") assert.equal(page.groups[0].rows[0].title, "Replacement")
    assert.ok(f.reads.every((path) => path === catalog))
  }
})

test("machine and executable changes block account reads through the last catalog check", async () => {
  for (const change of ["machine", "path", "version", "launchKind"]) {
    const f = fixture()
    f.read = (path) => {
      if (path === "info") {
        if (change === "machine") f.current.machineId = "another-machine"
        else if (change === "launchKind") f.harness.launchKind = "replacement"
        else f.harness.readiness[change] = change === "path" ? "/different" : "2.0"
      }
      return f.get(path)
    }
    const page = await load(f.service, target)
    assert.ok(page.note)
    assert.equal(f.reads.includes(accounts), false, change)
    assert.deepEqual(f.writes, [])
  }
})

test("a failed account read reloads current details and keeps diagnostics private", async () => {
  const f = fixture()
  f.read = (path) => {
    if (path !== accounts) return f.get(path)
    f.harness.readiness.version = "3.1"
    throw new Error("private diagnostic")
  }
  const page = await load(f.service, target)
  assert.equal(page.title, "Codex")
  assert.match(page.note, /accounts/i)
  assert.equal(page.groups[0].rows.find((row) => row.title === "Version").value, "3.1")
  assert.doesNotMatch(JSON.stringify(page), /private diagnostic/)
  assert.equal((await load(f.service, click(page, 0))).title, "Harnesses")
  assert.deepEqual(f.writes, [])
})

test("loss of the catalog during fallback leaves only a clean roster refresh", async () => {
  const f = fixture()
  f.read = (path) => {
    if (f.reads.includes(accounts)) throw new Error("private failure")
    return f.get(path)
  }
  const page = await load(f.service, target)
  assert.equal(page.title, "Harnesses")
  assert.match(page.note, /refresh/i)
  assert.deepEqual(page.groups, [])
  assert.deepEqual(
    page.actions.map((action) => action.title),
    ["Refresh"]
  )
  f.read = (path) => f.get(path)
  const refreshed = await load(f.service, click(page, page.actions[0].id))
  assert.equal(refreshed.groups[0].rows[0].title, "Codex")
  assert.deepEqual(f.writes, [])
})

test("an existing sign-in takes precedence over a new target and rotates the token", async () => {
  let calls = 0
  const service = settingsService(
    {
      harnesses() {
        calls++
        return {
          title: "Existing sign-in",
          authPending: true,
          authUrl: "https://example.org/login"
        }
      }
    },
    { write() {}, secureFields: true, authAvailable: true, harnessTargets: true }
  )
  const first = await load(service, root)
  const resumed = await load(service, target)
  assert.equal(resumed.auth_pending, true)
  assert.notEqual(resumed.token, first.token)
  assert.deepEqual(service(line({ visit: first.token, host: "example.org" })), rejected)
  assert.equal(calls, 1)
})
