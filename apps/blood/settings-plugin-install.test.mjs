import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { bundled, fake, installed } from "./settings-plugins-fixture.mjs"
import { pluginsPanel } from "./settings-plugins.mjs"
import { expectFailure, load, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"
import { action, line, mutations, page, pipe, start } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const list = "plugins/catalog"
const path = list + "/dev.example%2Fissues"
const installPath = path + "/install"
const marker = "synthetic-only-413"
const entry = () => ({
  id: "dev.example/issues",
  name: "Issues",
  publisher: "dev.example",
  description: "Track issues",
  version: "1.2.3",
  source: "first-party",
  transport: "stdio",
  install: { kind: "bundled" },
  capabilities: bundled().capabilities
})

function fixture(item = entry()) {
  const state = fake()
  state.blockedPublishers = () => state.blocked
  state.blocked = []
  state.data[list] = { entries: [item] }
  state.data[path] = item
  state.secureFields = true
  state.recorded = []
  state.consent = {
    record: (details) => {
      assert.deepEqual(state.writes, [])
      state.recorded.push(structuredClone(details))
      return randomUUID()
    }
  }
  state.reply = () => {
    const plugin = bundled()
    state.data.mcps.push(plugin)
    return structuredClone(plugin)
  }
  const service = settingsService({ plugins: pluginsPanel }, state)
  const navigate = (panel, title) => load(service, action(panel, title))
  async function inspect() {
    const home = await load(service, start("plugins"))
    const catalog = await navigate(home, "Browse Plugins")
    return navigate(catalog, "Details")
  }
  const review = async () => navigate(await inspect(), "Add…")
  return { state, service, inspect, review, navigate }
}

test("catalog installation requires an explicit review and verified consent before one POST", async () => {
  const { state, service, review } = fixture()
  const add = await review()
  assert.equal(add.title, "Add Issues")
  assert.match(JSON.stringify(add), /Publisher/)
  assert.match(JSON.stringify(add), /receive workspace details/)
  assert.match(JSON.stringify(add), /agree to the Plugin Terms/)
  assert.match(JSON.stringify(add), /Incoming connections/)
  const terms = action(add, "Plugin Terms")
  assert.equal(add.actions.find((item) => item.id === terms.action).plugin_terms, true)
  assert.deepEqual(service(line(terms)), rejected)
  const submit = action(add, "Install")
  assert.ok(submit.confirmed)
  assert.deepEqual(service(line({ ...submit, confirmed: false })), rejected)
  assert.deepEqual(state.writes, [])
  assert.deepEqual(state.recorded, [])
  const result = await load(service, submit)
  assert.equal(result.title, "Issues")
  assert.ok(result.groups.length)
  assert.deepEqual(state.recorded, [entry()])
  assert.deepEqual(state.writes, [
    { method: "POST", path: installPath, body: { values: {} }, status: 200 }
  ])
  assert.equal(state.refreshes, 1)
  assert.deepEqual(service(line(submit)), rejected)
})

test("leaving the install form invalidates any pending approval without saving consent", async () => {
  const { state, service, review } = fixture()
  const add = await review()
  const submit = action(add, "Install")
  await load(service, { ...submit, confirmed: false, action: 0 })
  assert.deepEqual(service(line(submit)), rejected)
  assert.deepEqual(state.writes, [])
  assert.deepEqual(state.recorded, [])
})

test("read-only, unwritable consent, malformed capabilities and unavailable secure controls never offer an installation", async () => {
  for (const mode of ["browse", "storage", "private", "capability", "secret"]) {
    const { state, inspect } = fixture()
    if (mode === "browse") delete state.write
    if (mode === "storage") delete state.consent
    if (mode === "private") state.data[path].description = "token=private"
    if (mode === "capability")
      state.data[path].capabilities.tools = [{ name: "run", effects: "unknown" }]
    if (mode === "secret") {
      state.secureFields = false
      state.data[path].install = {
        kind: "package",
        registryType: "npm",
        command: "npx",
        args: ["pkg"],
        fields: [{ key: "env:API_KEY", type: "secret", required: true, label: "API key" }]
      }
    }
    const panel = await inspect()
    assert.equal(
      panel.actions.some((button) => button.title === "Add…"),
      false,
      mode
    )
    assert.deepEqual(state.writes, [])
    assert.deepEqual(state.recorded, [])
  }
})

test("scope, policy, catalog metadata, configuration and inventory are frozen at review", async () => {
  for (const mode of [
    "boot",
    "blocked",
    "version",
    "capability",
    "package",
    "installed",
    "name",
    "ambiguous",
    "gone"
  ]) {
    const { state, service, review } = fixture()
    const add = await review()
    if (mode === "boot") state.info.machineId = "different"
    if (mode === "blocked") state.blocked.push("DEV.EXAMPLE")
    if (mode === "version") state.data[path].version = "2"
    if (mode === "capability") state.data[path].capabilities.tools.push({ name: "Write" })
    if (mode === "package")
      state.data[path].install = {
        kind: "package",
        registryType: "npm",
        fields: [],
        args: ["private"],
        command: "npx"
      }
    if (mode === "installed") state.data.mcps.push(bundled())
    if (mode === "name") state.data.mcps.push(installed({ name: "ISSUES" }))
    if (mode === "ambiguous") state.data.mcps.push({ id: "invalid" })
    if (mode === "gone") delete state.data[path]
    const response = await load(service, action(add, "Install"))
    assert.match(response.note, /changed/, mode)
    assert.deepEqual(state.writes, [])
    assert.deepEqual(state.recorded, [])
  }
})

test("an absent, failed or invalid durable record stops installation", async () => {
  for (const record of [
    () => undefined,
    () => "error",
    () => {
      throw new Error(marker)
    }
  ]) {
    const { state, service, review } = fixture()
    state.consent.record = record
    const result = await load(service, action(await review(), "Install"))
    assert.match(result.note, /save plugin consent/)
    assert.doesNotMatch(JSON.stringify(result), new RegExp(marker))
    assert.deepEqual(state.writes, [])
  }
})

test("a lost or conflicting installation receipt remains unconfirmed and is never replayed", async () => {
  for (const mode of [
    "lost",
    "missing",
    "server",
    "identity",
    "version",
    "catalog",
    "command",
    "name",
    "disabled",
    "conflict"
  ]) {
    const { state, service, review } = fixture()
    state.reply = () => {
      const plugin = bundled()
      if (mode === "lost") throw new Error(marker)
      if (mode !== "missing") state.data.mcps.push(structuredClone(plugin))
      if (mode === "server") plugin.id = "other"
      if (mode === "identity") plugin.createdAt = "2026-02-01T00:00:00.000Z"
      if (mode === "version") plugin.catalogVersion = "1.0"
      if (mode === "catalog") plugin.catalogId = "dev.example/other"
      if (mode === "command") plugin.command = "other"
      if (mode === "name") plugin.name = "Test"
      if (mode === "disabled") plugin.enabled = false
      if (mode === "conflict") state.data.mcps.push(bundled())
      return plugin
    }
    const submit = action(await review(), "Install")
    await expectFailure(service, submit, "unconfirmed", mode)
    assert.deepEqual(service(line(submit)), rejected)
    assert.equal(state.writes.length, 1)
  }
})

test("package secrets go once to their declared environment keys, never into consent or the panel", async () => {
  const spec = {
    kind: "package",
    registryType: "npm",
    command: "npx",
    args: ["-y", "@example/issues"],
    fields: [{ key: "env:ISSUES_KEY", type: "secret", required: true, label: "API key" }]
  }
  const { state, service, review } = fixture({ ...entry(), source: "popular", install: spec })
  state.reply = () => {
    const p = { ...bundled(), command: "npx", args: spec.args }
    state.data.mcps.push(p)
    return p
  }
  const panel = await review()
  assert.equal(panel.fields[0].secret, true)
  assert.equal(panel.fields[0].value, "")
  const submit = action(panel, "Install")
  submit.fields[0].value = marker
  const result = await load(service, submit)
  assert.ok(result.groups.length)
  assert.deepEqual(state.writes[0].body, { values: { "env:ISSUES_KEY": marker } })
  assert.doesNotMatch(JSON.stringify([panel, state.recorded, result]), new RegExp(marker))
})

test("remote plugins identify the endpoint, omit private paths and use server auth detection", async () => {
  const url = "https://example.invalid/private-route"
  const { state, service, review } = fixture({
    ...entry(),
    source: "popular",
    transport: "http",
    url,
    install: { kind: "remote", url, fields: [] }
  })
  state.reply = () => {
    const plugin = installed({ catalogId: entry().id, catalogVersion: entry().version, url })
    state.data.mcps.push(plugin)
    return plugin
  }
  const add = await review()
  assert.match(JSON.stringify(add), /example.invalid/)
  assert.doesNotMatch(JSON.stringify(add), /private-route/)
  const result = await load(service, action(add, "Install"))
  assert.ok(result.groups.length)
  assert.deepEqual(state.writes[0].body, { values: {} })
})

test(
  "the managed reader saves the exact version receipt before requesting installation",
  { skip: process.platform === "win32" },
  async (t) => {
    const routes = {}
    const server = await managedServer(t, { routes })
    const { pages, home } = server
    const consent = join(
      home,
      "Library",
      "Application Support",
      "Codevisor Blood",
      "plugin-consent.json"
    )
    pages.set("/v1/" + list, { entries: [entry()] })
    pages.set("/v1/" + path, entry())
    pages.set("/v1/mcps", [])
    pages.set("/v1/sync/mcp-overlays", { namespace: "mcp-overlays", entries: [] })
    const method = "POST /v1/" + installPath
    let saved
    routes[method] = (input) => {
      assert.deepEqual(input, { values: {} })
      saved = JSON.parse(readFileSync(consent, "utf8"))
      pages.set("/v1/mcps", [bundled()])
      return { status: 200, body: bundled() }
    }
    for (const mode of ["read-only", "interactive"]) {
      const client = await managedClient(home, mode)
      t.after(() => client.close())
      const open = await pipe(t, client.open)
      const homePage = await page(open, start("plugins"))
      const catalog = await page(open, action(homePage, "Browse Plugins"))
      const details = await page(open, action(catalog, "Details"))
      assert.equal(existsSync(consent), false)
      if (mode === "read-only") {
        assert.ok(!details.actions.some((button) => button.title === "Add…"))
        continue
      }
      const add = await page(open, action(details, "Add…"))
      const submit = action(add, "Install")
      assert.equal((await open(line({ ...submit, confirmed: false }))).ok, false)
      assert.deepEqual(mutations(server), [])
      assert.equal(existsSync(consent), false)
      const installedPage = await page(open, submit)
      assert.equal(installedPage.title, "Issues")
      assert.ok(installedPage.groups.length)
      assert.equal((await open(line(submit))).ok, false)
    }
    assert.equal(saved.entries.length, 1)
    const { body, account } = saved.entries[0]
    assert.equal(account, null)
    assert.equal(body.noticeVersion, 1)
    assert.equal(body.pluginId, entry().id)
    assert.equal(body.metadata.version, entry().version)
    assert.equal(statSync(consent).mode & 0o777, 0o600)
    assert.deepEqual(mutations(server), [method])
  }
)

test("a remote host with a server-added trailing slash confirms, but a moved endpoint does not", async () => {
  const url = "https://mcp.stripe.com"
  for (const changed of [false, true]) {
    const { state, service, review } = fixture({
      ...entry(),
      source: "popular",
      transport: "http",
      url,
      install: { kind: "remote", url, fields: [] }
    })
    state.reply = () => {
      const server = installed({
        catalogId: entry().id,
        catalogVersion: entry().version,
        url: url + "/"
      })
      state.data.mcps.push({ ...server, url: changed ? "https://example.invalid/" : server.url })
      return server
    }
    const request = action(await review(), "Install")
    if (changed) await expectFailure(service, request, "unconfirmed")
    else assert.equal((await load(service, request)).title, "Issues")
    assert.equal(state.writes.length, 1)
  }
})

test("the receipt and inventory must keep the approved launch arguments", async () => {
  for (const both of [false, true]) {
    const { state, service, review } = fixture()
    state.reply = () => {
      const server = bundled()
      const other = { ...server, args: ["dev.example/other"] }
      state.data.mcps.push(other)
      return both ? other : server
    }
    await expectFailure(service, action(await review(), "Install"), "unconfirmed")
    assert.equal(state.writes.length, 1)
  }
})
