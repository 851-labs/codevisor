import assert from "node:assert/strict"
import test from "node:test"

import { catalogReadKind } from "./settings-plugin-catalog.mjs"
import { bundled, fake, installed } from "./settings-plugins-fixture.mjs"
import { pluginsPanel } from "./settings-plugins.mjs"
import { click, expectFailure, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const list = "plugins/catalog"
const detail = list + "/dev.example%2Fissues"
const signIn = detail + "/sign-in"
const url = "https://private.invalid/mcp"

function entry(overrides = {}) {
  return {
    id: "dev.example/issues",
    publisher: "dev.example",
    name: "Issues",
    description: "Track issues",
    version: "1.2.3",
    source: "first-party",
    transport: "stdio",
    install: { kind: "bundled" },
    ageRating: 13,
    capabilities: bundled().capabilities,
    ...overrides
  }
}

function remote() {
  return entry({
    transport: "http",
    source: "popular",
    url,
    install: { kind: "remote", url, fields: [] }
  })
}

function fixture(items = [entry()], ...servers) {
  const state = fake(...servers)
  state.blocked = []
  state.blockedPublishers = () => state.blocked
  state.data[list] = { entries: items }
  state.data[detail] = items[0]
  return state
}

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function row(page, title) {
  const found = rows(page).find((item) => item.title === title)
  assert.ok(found, title)
  return found
}

function buttons(page) {
  return [...page.actions, ...rows(page).flatMap((item) => item.actions)]
}

function request(page, title, target) {
  const actions = target ? row(page, target).actions : buttons(page)
  const button = actions.find((item) => item.title === title)
  assert.ok(button, title)
  return click(page, button.id)
}

async function panel(state) {
  const service = settingsService({ plugins: pluginsPanel }, state)
  const root = await load(service, { ...open, tab: "plugins" })
  const run = (page, title, target) => load(service, request(page, title, target))
  const browse = () => run(root, "Browse Plugins")
  const inspect = async () => run(await browse(), "Details")
  const back = (page) => load(service, click(page, 0))
  const search = (page, value) =>
    load(service, { ...request(page, "Search"), fields: [{ key: "query", value }] })
  return { service, browse, inspect, run, search, back }
}

test("explicit browse and search keep server order, page filtered results and restore the search", async () => {
  const state = fixture([])
  state.blocked.push("bad.co")
  const items = Array.from({ length: 21 }, (_, index) =>
    entry({ name: "Issue " + index, id: "dev.example/issue_" + index })
  )
  const path = list + "?query=C%2B%2B%20%26%20%E9%9B%AA%2F%23"
  state.data[path] = {
    entries: [
      entry({ source: "registry", id: "dev.example/registry" }),
      entry({ id: "BAD.co/spoof", publisher: "dev.example" }),
      entry({ id: "bad.co/again" }),
      ...items
    ]
  }
  items[0].source = undefined
  items[1].source = "popular"
  items[1].publisher = "bad.co"
  state.data[list + "/dev.example%2Fissue_20"] = items[20]
  const { browse, search, run, back } = await panel(state)
  assert.deepEqual(state.reads, ["mcps", "sync/mcp-overlays"])
  const initial = await browse()
  assert.equal(rows(initial)[0].title, "No plugins available")
  const first = await search(initial, "   C++ & 雪/#  ")
  assert.deepEqual(
    rows(first).map((item) => item.title),
    items.slice(0, 20).map((item) => item.name)
  )
  assert.match(rows(first)[1].detail, /dev.example.*Popular/)
  const more = await run(first, "More")
  assert.deepEqual(
    rows(more).map((item) => item.title),
    ["Issue 20"]
  )
  const description = await run(more, "Details")
  assert.equal(description.title, "Issue 20")
  const returned = await back(description)
  assert.equal(returned.fields[0].value, "C++ & 雪/#")
  assert.equal(rows(returned)[0].title, "Issue 20")
  assert.equal(rows(await back(returned))[0].title, "Issue 0")
  assert.deepEqual(
    state.reads.filter((p) => p.startsWith(list)),
    [list, path, list + "/dev.example%2Fissue_20"]
  )
})

test("empty matches, clear, blank search and retry use only the requested query", async () => {
  const state = fixture()
  const { browse, search, run } = await panel(state)
  const failure = await search(await browse(), "Paper")
  assert.doesNotMatch(JSON.stringify(failure), /private/)
  state.data[list + "?query=Paper"] = { entries: [] }
  const none = await run(failure, "Retry")
  assert.equal(rows(none)[0].title, "No matching plugins")
  const cleared = await run(none, "Clear")
  assert.equal(cleared.fields[0].value, "")
  assert.equal(rows(await search(cleared, "    "))[0].title, "Issues")
  assert.deepEqual(
    state.reads.filter((p) => p.startsWith(list)),
    [list, list + "?query=Paper", list + "?query=Paper", list, list]
  )
})

test("read-only Open follows exact catalogId even when the installed name differs", async () => {
  const plugin = installed({ name: "Renamed", catalogId: "dev.example/issues" })
  const other = installed({ id: "other", catalogId: "dev.example/Issues" })
  const state = fixture([entry(), entry({ id: "dev.example/new", name: "Renamed" })], plugin, other)
  state.write = undefined
  state.data["sync/mcp-overlays"].entries.push({
    key: "enable|local|Renamed",
    value: { enabled: false }
  })
  const { browse, run, back } = await panel(state)
  const page = await browse()
  assert.equal(row(page, "Issues").value, "Installed · Off")
  assert.equal(row(page, "Renamed").value, "Not installed")
  const opened = await run(page, "Open", "Issues")
  assert.equal(opened.title, "Renamed")
  assert.match(opened.note, /read-only/)
  assert.equal(
    buttons(opened).some((button) => button.writing),
    false
  )
  plugin.catalogId = "dev.example/new"
  const refreshed = await back(opened)
  assert.equal(row(refreshed, "Issues").value, "Not installed")
  assert.equal(row(refreshed, "Renamed").value, "Installed · Off")
  assert.deepEqual(state.writes, [])
})

test("ambiguous or invalid installations cannot redirect Open or look uninstalled", async () => {
  const plugin = bundled()
  const state = fixture([entry()], plugin)
  const { browse, run, back } = await panel(state)
  const first = await browse()
  state.data.mcps.push(installed({ id: "two", name: "Second", catalogId: plugin.catalogId }))
  const stale = await run(first, "Open")
  assert.deepEqual(rows(stale), [])
  const ambiguous = await back(stale)
  assert.match(row(ambiguous, "Issues").value, /Installed.*unavailable/)
  assert.deepEqual(
    buttons(ambiguous).filter((button) => button.title === "Open"),
    []
  )
  state.data.mcps = [{ ...plugin, name: "Bearer private" }]
  const invalid = await run(ambiguous, "Details")
  assert.match(row(invalid, "Status").value, /Installed.*unavailable/)
  assert.equal(
    buttons(invalid).some((button) => button.writing),
    false
  )
})

test("an installed detail reached through the catalog rechecks its match and policy before writes", async () => {
  for (const variant of ["duplicate", "blocked"]) {
    const plugin = bundled()
    const state = fixture([entry()], plugin)
    const { inspect, run, service } = await panel(state)
    const installedPage = await run(await inspect(), "Open")
    const remove = request(installedPage, "Remove Plugin")
    if (variant === "blocked") state.blocked.push("dev.example")
    else state.data.mcps.push(installed({ id: "two", name: "Copy", catalogId: plugin.catalogId }))
    await expectFailure(service, { ...remove, confirmed: true }, "unconfirmed")
    assert.deepEqual(state.writes, [])
  }
})

test("missing or malformed preferences fail closed without catalog reads", async () => {
  for (const blocked of [undefined, "dev.example", [null], ["bad/publisher"]]) {
    const state = fixture()
    if (blocked === undefined) delete state.blockedPublishers
    else state.blocked = blocked
    const { browse } = await panel(state)
    const failure = await browse()
    assert.match(failure.note, /blocked publishers/)
    assert.equal(state.reads.includes(list), false)
    assert.deepEqual(rows(failure), [])
  }
})

test("a block made while viewing a plugin applies to its capability links and Back", async () => {
  const state = fixture()
  const { inspect, run, back } = await panel(state)
  const description = await inspect()
  state.blocked.push("dev.example")
  const unavailable = await run(description, "View", "Tools")
  assert.doesNotMatch(JSON.stringify(unavailable), /Find|Issues/)
  assert.equal(rows(await back(unavailable))[0].title, "No plugins available")
})

test("unsafe, duplicate and stale identities do not lead to another plugin", async () => {
  const state = fixture([
    entry({ id: "dev.example/dup" }),
    entry({ id: "dev.example/dup", name: "Dupe" }),
    entry({ id: "dev.example/.." }),
    entry({ id: "dev.example/a/b" }),
    entry({ id: "dev.example/%2f" }),
    entry({ id: "dev.example/no", name: "Bearer private" }),
    null,
    entry()
  ])
  state.data[detail] = entry({ id: "dev.example/different", name: "Other" })
  const { browse, run } = await panel(state)
  const page = await browse()
  assert.equal(rows(page).length, 1)
  const stale = await run(page, "Details")
  assert.deepEqual(rows(stale), [])
  assert.doesNotMatch(JSON.stringify(stale), /Other|private/)
})

test("catalog previews show safe metadata and Swift capability lists without installation or configuration", async () => {
  const fields = [{ key: "env:private", label: "private", type: "secret", default: "private" }]
  const item = entry({
    docsUrl: url,
    iconUrl: url,
    accounts: { label: "private", fields, oauth: { tokenUrl: url } },
    install: { kind: "package", command: "private", args: ["private"], fields, registryType: "npm" }
  })
  item.capabilities.tools.push({ name: "Bearer private", description: "token=private" })
  item.capabilities.events[0].description = "https://private.invalid"
  item.capabilities.skills[0].description = "api_key=private"
  const state = fixture([item])
  const { inspect, run, back } = await panel(state)
  let page = await inspect()
  assert.equal(row(page, "Issues").detail, "Track issues")
  assert.equal(row(page, "Version").value, "1.2.3")
  assert.equal(row(page, "Declared age rating").value, "13+")
  assert.equal(row(page, "Configuration fields").value, "1")
  assert.match(JSON.stringify(page), /consent/)
  assert.doesNotMatch(JSON.stringify(page), /private|Hooks|ingress/)
  assert.deepEqual(page.fields, [])
  assert.equal(
    buttons(page).some((button) => button.writing || /Install|Sign.In/.test(button.title)),
    false
  )
  for (const [title, name] of [
    ["Tools", "Find"],
    ["Skills", "Triage"],
    ["Panes", "Board"],
    ["Events", "Updated"]
  ]) {
    const listPage = await run(page, "View", title)
    assert.equal(rows(listPage)[0].title, name)
    if (title === "Tools") {
      assert.equal(rows(listPage)[0].value, "App")
      assert.equal(rows(listPage)[1].title, "Name unavailable")
    }
    assert.doesNotMatch(JSON.stringify(listPage), /private/)
    page = await back(listPage)
  }
  assert.deepEqual(state.writes, [])
  assert.equal(
    state.reads.some((path) => /tools|accounts|sign-in/.test(path)),
    false
  )
})

test("large capability lists fit the wire and page without discovery", async () => {
  const item = entry()
  item.capabilities.tools = Array.from({ length: 201 }, (_, index) => ({
    name: "Item " + index,
    description: "雪".repeat(800)
  }))
  const state = fixture([item])
  const { inspect, run, back } = await panel(state)
  const description = await inspect()
  assert.equal(row(description, "Tools").value, "201")
  const count = state.reads.length
  const first = await run(description, "View", "Tools")
  const next = await run(first, "More")
  assert.equal(rows(next)[0].title, "Item 200")
  assert.equal(rows(await back(next))[0].title, "Item 0")
  assert.equal(state.reads.length, count)
})

test("OAuth discovery requires a fresh confirmation each time and never signs in", async () => {
  const state = fixture([remote()])
  const { inspect, run, service } = await panel(state)
  let page = await run(await inspect(), "Refresh")
  assert.equal(state.reads.includes(signIn), false)
  assert.equal(row(page, "Sign-in").value, "Not checked")
  assert.doesNotMatch(JSON.stringify(page), /private/)
  for (const [oauth, expected] of [
    ["required", "Required"],
    ["optional", "Optional"],
    ["none", "No OAuth detected"],
    ["private", "Unknown"]
  ]) {
    state.data[signIn] = { oauth }
    const input = request(page, "Check Sign-In")
    assert.deepEqual(service(line(input)), rejected)
    const confirmed = { ...input, confirmed: true }
    page = await load(service, confirmed)
    assert.deepEqual(service(line(confirmed)), rejected)
    assert.equal(row(page, "Sign-in").value, expected)
  }
  assert.equal(state.reads.filter((path) => path === signIn).length, 4)
  assert.deepEqual(state.writes, [])
})

test("read-only, credential-bearing and account-managed entries cannot probe external services", async () => {
  for (const variant of ["read-only", "credentials", "accounts"]) {
    const item = remote()
    if (variant === "credentials") {
      item.url += "?token=private"
      item.install.url = item.url
    }
    if (variant === "accounts") item.accounts = { fields: [], label: "private" }
    const state = fixture([item])
    if (variant === "read-only") state.write = undefined
    const { inspect } = await panel(state)
    const page = await inspect()
    assert.equal(row(page, "Status").value, "Not installed")
    assert.equal(
      buttons(page).some((button) => button.confirm || button.writing),
      false
    )
    assert.doesNotMatch(JSON.stringify(page), /private/)
    assert.equal(state.reads.includes(signIn), false)
  }
})

test("stale confirmations cannot check a changed target, machine, installation or publisher", async () => {
  for (const variant of ["endpoint", "version", "machine", "installed", "blocked"]) {
    const state = fixture([remote()])
    const { inspect, service } = await panel(state)
    const input = request(await inspect(), "Check Sign-In")
    if (variant === "endpoint") {
      state.data[detail].url += "/changed"
      state.data[detail].install.url = state.data[detail].url
    }
    if (variant === "version") state.data[detail].version = "2"
    if (variant === "machine") state.info.id = "other"
    if (variant === "installed") state.data.mcps.push(bundled())
    if (variant === "blocked") state.blocked.push("dev.example")
    const changed = await load(service, { ...input, confirmed: true })
    assert.deepEqual(rows(changed), [])
    assert.equal(state.reads.includes(signIn), false)
    assert.deepEqual(state.writes, [])
  }
})

test("credential-like or oversized queries are neither requested nor echoed", async () => {
  const state = fixture()
  const { browse, search } = await panel(state)
  let page = await browse()
  const before = state.reads.length
  for (const query of ["Bearer private", "token=private", "cookie=private", url, "x".repeat(161)]) {
    page = await search(page, query)
    assert.doesNotMatch(JSON.stringify(page), /private|xxx/)
    assert.equal(state.reads.length, before)
  }
})

test("the transport allowlist distinguishes canonical GET routes from probes and unsafe paths", () => {
  assert.equal(catalogReadKind(list), "catalog")
  assert.equal(catalogReadKind(list + "?query=C%2B%2B%20%26%20notes"), "catalog")
  assert.equal(catalogReadKind(detail), "catalog")
  assert.equal(catalogReadKind(signIn), "sign-in")
  for (const suffix of [
    "?query=",
    "?query=x&other=y",
    "?query=%",
    "?query=token%3Dprivate",
    "/dev.example/issues",
    "/dev.example%2F..",
    "/dev.example%252Fissues",
    "/dev.example%2Fissues/install",
    "/dev.example%2Fissues/sign-in?query=x",
    "/dev.example%2Fissues#fragment"
  ])
    assert.equal(catalogReadKind(list + suffix), undefined, suffix)
})
