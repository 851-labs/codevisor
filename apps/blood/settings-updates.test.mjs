import assert from "node:assert/strict"
import { test } from "node:test"

import { updatesPanel } from "./settings-updates.mjs"

const startedAt = "2026-12-10T09:00:00.000Z"
const checkedAt = "2026-12-10T09:05:00.000Z"
const local = "private-server"
const checkPath = "harnesses/check-updates"

function run(state = "idle", harnessIds = [], fields = {}) {
  return { state, harnessIds, pausing: 0, startedAt, ...fields }
}

function ready(id = "claude-code", name = "Claude Code", fields = {}) {
  return {
    id,
    name,
    symbolName: "terminal",
    installed: true,
    authRequired: false,
    needsSignIn: false,
    canUninstall: true,
    version: "1.2.3",
    state: "ready",
    ...fields
  }
}

function entry(key, harnesses) {
  return { key, value: { harnesses }, timestamp: { wallMs: 20, counter: 0, deviceId: key } }
}

function catalogRow({ id, name, version }) {
  return {
    id,
    name,
    symbolName: "terminal",
    source: "registry",
    launchKind: "executable",
    enabled: true,
    settings: { global: { installed: true, enabled: true } },
    readiness: { state: "ready", version, path: "/private/bin/tool" },
    updateInfo: {
      installedVersion: version,
      latestVersion: "1.3.0",
      updateAvailable: true,
      installOrigin: "npm",
      source: "npm",
      checkedAt
    }
  }
}

function fixture(harnesses = [ready()]) {
  const state = {
    info: {
      id: local,
      machineId: "private-machine",
      kind: "local",
      version: "0.45.1",
      platform: "darwin",
      name: "Private Mac",
      bindHost: "127.0.0.1"
    },
    report: {
      namespace: "harness-readiness",
      entries: [entry(local, harnesses), entry("other", [ready("pi", "Private remote")])]
    },
    run: run(),
    catalog: harnesses.map(catalogRow),
    reads: [],
    writes: [],
    refreshes: 0,
    async get(path) {
      state.reads.push(path)
      if (path === "updates/run") return structuredClone(state.run)
      if (path === "sync/harness-readiness") return structuredClone(state.report)
      throw new Error("Unexpected request")
    },
    async write(method, path, body, status = 200) {
      state.writes.push({ method, path, body, status })
      if (path === checkPath) return structuredClone(state.catalog)
      return state.start()
    },
    refresh() {
      state.refreshes++
    }
  }
  return state
}

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function row(page, title) {
  return rows(page).find((item) => item.title === title)
}

function action(page, title) {
  return page.actions.find((item) => item.title === title)
}

function changes(page) {
  const actions = [...page.actions, ...rows(page).flatMap((item) => item.actions ?? [])]
  return actions.filter((item) => item.change)
}

async function check(state) {
  const page = await updatesPanel(state)
  return action(page, "Check for Updates").change({ harnessIds: ["other"] })
}

test("read-only status uses just the local report and update run, including refresh", async () => {
  const state = fixture([
    ready(),
    ready("pi", "Pi", { state: "blocked", reason: "/private/details" }),
    ready("gemini", "Gemini CLI", { state: "signInRequired", needsSignIn: true }),
    ready("custom:tool", "Private custom"),
    ready("missing", "Private missing", { installed: false, state: "notInstalled" })
  ])
  const page = await updatesPanel({ ...state, write: undefined })
  assert.match(page.note, /Blood releases are separate/)
  assert.equal(row(page, "Local server").value, "0.45.1")
  assert.match(row(page, "Claude Code").detail, /1\.2\.3/)
  assert.match(row(page, "Pi").detail, /Needs attention/)
  assert.doesNotMatch(JSON.stringify(page), /private|signIn|claude-code|127\.0\.0\.1/i)
  assert.deepEqual(changes(page), [])

  state.run = run("pausing", ["pi"], { pausing: 1 })
  const next = await action(page, "Refresh Status").run({})
  assert.match(row(next, "Local server").detail, /Pausing 1 chat…/)
  assert.match(row(next, "Pi").value, /Pausing/)
  assert.deepEqual(changes(next), [])
  assert.deepEqual(state.reads, [
    "updates/run",
    "sync/harness-readiness",
    "updates/run",
    "sync/harness-readiness"
  ])
  assert.equal(state.refreshes, 0)
})

test("nonlocal and unverified identities cannot open the installed server panel", async () => {
  for (const fields of [{ kind: "remote" }, { platform: "linux" }, { id: "" }]) {
    const state = fixture()
    Object.assign(state.info, fields)
    const page = await updatesPanel(state)
    assert.match(page.note, /installed local server/)
    assert.deepEqual(state.reads, [])
    assert.deepEqual(state.writes, [])
  }
})

test("active runs show progress without offering competing changes or cancellation", async () => {
  const state = fixture([ready(), ready("pi", "Pi")])
  const ids = ["claude-code", "pi"]
  for (const [progress, detail] of [
    [run("pausing", ids, { pausing: 4 }), /Pausing 4 chats/],
    [run("updating", ids, { currentHarnessId: ids[0] }), /1 of 2/],
    [run("continuing", ids), /Continuing chats/],
    [run("holding", ids), /Waiting for an app/],
    [run("restarting"), /restarting/]
  ]) {
    state.run = progress
    const page = await updatesPanel(state)
    assert.match(row(page, "Local server").detail, detail)
    assert.deepEqual(changes(page), [])
    if (progress.state === "updating") {
      assert.equal(row(page, "Claude Code").value, "Updating…")
      assert.equal(row(page, "Pi").value, "Waiting to update…")
    }
  }
  assert.deepEqual(state.writes, [])
})

test("check is explicit and scoped, and only the confirmed harness starts updating", async () => {
  const state = fixture([
    ready(),
    ready("pi", "Pi", { state: "disabled" }),
    ready("gone", "Missing", { installed: false, state: "notInstalled" }),
    ready("custom:mine", "Private Tool")
  ])
  state.catalog[1].updateInfo = {
    ...state.catalog[1].updateInfo,
    latestVersion: "1.2.3",
    updateAvailable: false
  }
  state.catalog.push(catalogRow(ready("extra", "Private Extra")))
  const initial = await updatesPanel(state)
  assert.deepEqual(state.writes, [])
  assert.deepEqual(
    changes(initial).map((item) => item.title),
    ["Check for Updates"]
  )
  const checkAction = action(initial, "Check for Updates")
  assert.equal(checkAction.run, undefined)
  const checked = await checkAction.change({ harnessIds: ["extra"] })
  assert.deepEqual(state.writes, [
    {
      method: "POST",
      path: checkPath,
      body: { harnessIds: ["claude-code", "pi"] },
      status: 200
    }
  ])
  assert.equal(state.refreshes, 1)
  assert.equal(row(checked, "Pi").value, "Up to date")
  assert.match(row(checked, "Pi").detail, /Disabled/)
  assert.equal(row(checked, "Pi").actions, undefined)
  assert.doesNotMatch(JSON.stringify(checked), /private|extra|claude-code/i)
  const target = row(checked, "Claude Code")
  assert.match(target.detail, /1\.2\.3 → 1\.3\.0/)
  assert.match(target.detail, /2026-12-10 09:05 UTC/)
  const [update] = target.actions
  assert.equal(update.run, undefined)
  assert.match(update.confirm, /Claude Code.*1\.3\.0.*pause/)

  state.start = () => {
    state.run = run("pausing", ["claude-code"], { pausing: 2, startedAt: checkedAt })
    return { accepted: true, queued: false, lifecycle: { phase: "updating", startedAt: checkedAt } }
  }
  const next = await update.change({ id: "pi", path: "update/apply" })
  assert.deepEqual(state.writes[1], {
    method: "POST",
    path: "harnesses/claude-code/update",
    body: undefined,
    status: 202
  })
  assert.equal(state.writes.length, 2)
  assert.equal(state.refreshes, 2)
  assert.match(row(next, "Local server").detail, /Pausing 2 chats/)
  assert.deepEqual(changes(next), [])
  await assert.rejects(update.change({}), /changed/)
  assert.equal(state.writes.length, 2)
})

test("bulk updates exclude major, app-managed, unavailable and removed harnesses", async () => {
  const state = fixture([
    ready(),
    ready("pi", "Pi"),
    ready("opencode", "OpenCode"),
    ready("codex", "Codex"),
    ready("gemini", "Gemini CLI"),
    ready("amp", "Amp"),
    ready("kimi", "Kimi CLI"),
    ready("goose", "goose")
  ])
  const [, pi, major, app, missing, removed, unsupported, bundled] = state.catalog
  pi.lifecycle = { phase: "failed", failedPhase: "updating", error: "private details" }
  major.updateInfo.latestVersion = "2.0.0"
  major.updateInfo.notes = "private release text"
  app.updateInfo.installOrigin = "appBundle"
  app.updateInfo.source = "sparkle"
  app.updateInfo.channel = "app"
  missing.readiness = { state: "unavailable", detail: "private reason" }
  removed.settings.global.installed = false
  delete unsupported.updateInfo
  bundled.readiness.path = "/private/Helper.app/Contents/tool"
  const page = await check(state)
  assert.doesNotMatch(JSON.stringify(page), /private/i)
  assert.equal(row(page, "Pi").actions[0].title, "Try Again")
  assert.match(row(page, "OpenCode").actions[0].confirm, /OpenCode 2.*plugins/)
  for (const name of ["Codex", "Gemini CLI", "Amp", "Kimi CLI", "goose"]) {
    assert.equal(row(page, name).actions, undefined)
  }

  state.start = () => {
    state.run = run("pausing", ["pi"], { startedAt: checkedAt })
    return { run: state.run }
  }
  const batch = action(page, "Update All")
  assert.match(batch.confirm, /2 harnesses.*Major updates are excluded.*pause/)
  const next = await batch.change({
    harnessIds: ["codex"],
    serverChannel: "alpha",
    holdForAppUpdate: true
  })
  assert.deepEqual(state.writes.slice(1), [
    {
      method: "POST",
      path: "updates/run",
      body: { harnessIds: ["claude-code", "pi"] },
      status: 202
    }
  ])
  assert.match(next.note, /accepted 1 of 2/)
  assert.deepEqual(changes(next), [])
})

test("a changed local identity, report, version or run invalidates confirmed actions", async () => {
  for (const mutate of [
    (state) => {
      state.info.machineId = "replacement"
    },
    (state) => {
      state.report.entries[0].timestamp.counter++
    },
    (state) => {
      state.report.entries[0].value.harnesses[0].version = "1.3.0"
    },
    (state) => {
      state.report.entries[0].deleted = true
    },
    (state) => {
      state.run = run("pausing", ["pi"])
    },
    (state) => {
      state.run.startedAt = checkedAt
    }
  ]) {
    const state = fixture([ready(), ready("pi", "Pi")])
    const page = await check(state)
    mutate(state)
    await assert.rejects(action(page, "Update All").change({}), /changed/)
    assert.equal(state.writes.length, 1)
    assert.equal(state.refreshes, 1)
  }
})

test("refresh keeps checks only for an unchanged snapshot and retires earlier actions", async () => {
  const state = fixture()
  const first = await check(state)
  const refreshed = await action(first, "Refresh Status").run({})
  assert.match(row(refreshed, "Claude Code").detail, /1\.2\.3 → 1\.3\.0/)
  await assert.rejects(row(first, "Claude Code").actions[0].change({}), /changed/)

  state.report.entries[0].value.harnesses[0].version = "1.4.0"
  const changed = await action(refreshed, "Refresh Status").run({})
  assert.match(row(changed, "Claude Code").detail, /1\.4\.0/)
  assert.equal(row(changed, "Claude Code").actions, undefined)
  assert.equal(state.writes.length, 1)
  assert.equal(state.refreshes, 1)
})

test("another lifecycle operation blocks all installations even with an idle run", async () => {
  const state = fixture([ready(), ready("pi", "Pi")])
  state.catalog[1].lifecycle = { phase: "updating", startedAt, targetVersion: "1.3.0" }
  const checked = await check(state)
  assert.equal(row(checked, "Pi").value, "Updating…")
  assert.deepEqual(changes(checked), [])

  state.report.entries[0].value.harnesses[1].state = "uninstalling"
  const refreshed = await action(checked, "Refresh Status").run({})
  assert.match(row(refreshed, "Pi").detail, /Uninstalling/)
  assert.deepEqual(changes(refreshed), [])
  assert.equal(state.writes.length, 1)
})

test("catalog identity and installed versions must agree with local readiness", async () => {
  const state = fixture([ready(), ready("pi", "Pi"), ready("gemini", "Gemini CLI")])
  const [renamed, moved, stale] = state.catalog
  renamed.name = "Private replacement"
  moved.readiness.version = "1.4.1"
  stale.updateInfo.installedVersion = "1.0.0"
  stale.readiness.version = "1.0.0"
  const page = await check(state)
  assert.deepEqual(
    changes(page).map((item) => item.title),
    ["Check for Updates"]
  )
  assert.doesNotMatch(JSON.stringify(page), /private|1\.3\.0/i)
  assert.match(row(page, "Gemini CLI").value, /Version changed/)
})

test("missing, ambiguous and malformed readiness or progress never grant update controls", async () => {
  for (const mutate of [
    (state) => {
      state.report.entries.shift()
    },
    (state) => {
      state.report.entries.push(entry(local.toUpperCase(), [ready()]))
    },
    (state) => {
      state.report.entries[0].value.harnesses.push(ready("CLAUDE-CODE", "Other"))
    },
    (state) => {
      state.report.entries[0].value.harnesses[0].id = "../private"
    },
    (state) => {
      state.run = run("updating", ["pi"], { currentHarnessId: "private" })
    },
    (state) => {
      state.run = run("idle", ["pi"])
    },
    (state) => {
      state.get = async () => {
        throw new Error("private transport error")
      }
    }
  ]) {
    const state = fixture()
    mutate(state)
    const page = await updatesPanel(state)
    assert.deepEqual(changes(page), [])
    assert.match(JSON.stringify(page), /unavailable/)
    assert.doesNotMatch(JSON.stringify(page), /private/i)
  }
  const empty = await updatesPanel(fixture([]))
  assert.match(JSON.stringify(empty), /No installed harnesses/)
  assert.deepEqual(changes(empty), [])
})

test("malformed catalogs, rejected writes and unconfirmed receipts produce safe errors", async () => {
  const invalid = fixture()
  invalid.catalog.push(catalogRow(ready("CLAUDE-CODE", "Private duplicate")))
  await assert.rejects(check(invalid), { message: /Couldn’t confirm .*Refresh Status/ })
  assert.equal(invalid.refreshes, 1)

  for (const start of [
    () => {
      throw new Error("private error")
    },
    () => ({ accepted: false })
  ]) {
    const state = fixture()
    state.start = start
    const page = await check(state)
    const update = row(page, "Claude Code").actions[0]
    await assert.rejects(update.change({}), {
      message: /^Couldn’t confirm the request\. Refresh Status before trying again\.$/
    })
    assert.equal(state.refreshes, 2)
    assert.equal(state.writes.length, 2)
  }
})

test("More and Back navigate a bounded snapshot without requests or hidden bulk targets", async () => {
  const state = fixture(Array.from({ length: 205 }, (_, i) => ready("tool-" + i, "Tool " + i)))
  const first = await check(state)
  const reads = state.reads.length
  const more = await action(first, "More").run({})
  const back = await more.back()
  for (const page of [first, more, back]) {
    assert.ok(rows(page).length <= 200)
    assert.ok(page.actions.length <= 4)
  }
  assert.equal(rows(back)[1].title, "Tool 0")
  assert.equal(rows(more).at(-1).title, "Tool 204")
  assert.equal(state.reads.length, reads)
  assert.equal(state.writes.length, 1)
  state.start = () => ({ run: run("pausing", ["tool-204"]) })
  await action(more, "Update This Page").change({})
  assert.deepEqual(state.writes[1].body.harnessIds, [
    "tool-198",
    "tool-199",
    "tool-200",
    "tool-201",
    "tool-202",
    "tool-203",
    "tool-204"
  ])
})

test("status observation tracks a run without checking or installing updates", async () => {
  const state = fixture()
  const first = await updatesPanel(state)
  assert.equal(first.updating, false)
  assert.equal(await first.observe(), undefined)
  state.run = run("updating", ["claude-code"], { currentHarnessId: "claude-code" })
  const updating = await first.observe()
  assert.equal(updating.updating, true)
  assert.match(row(updating, "Local server").detail, /1 of 1/)
  assert.equal(await updating.observe(), undefined)
  state.run = run()
  const done = await updating.observe()
  assert.equal(done.updating, false)
  assert.deepEqual(state.writes, [])
  assert.equal(state.reads.length, 10)
  assert.ok(
    state.reads.every((path) => path === "updates/run" || path === "sync/harness-readiness")
  )
})
