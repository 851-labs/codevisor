import assert from "node:assert/strict"
import { test } from "node:test"

import { pluginIdentity, pluginOffers, pluginOpening, pluginSummary } from "./plugin-offers.mjs"

const plugin = "b8c42999-c129-410b-bb65-2e5c7e8f1d95"
const pane = {
  id: "FF9F8072-0443-402A-B8E0-73335AF9C831",
  providerId: "plugin:" + plugin,
  paneType: "events",
  title: "Recent events"
}
const app = {
  viewId: "view-1",
  machineId: "cloud:studio",
  serverId: plugin,
  serverName: "Test Events",
  toolName: "show_events",
  resourceUri: "ui://test-events/events.html"
}
const appPane = {
  ...pane,
  providerId: "plugin-app",
  paneType: "app",
  resourceKind: "app-view",
  resourceId: app.viewId,
  metadata: JSON.stringify(app)
}
const identity = { plugin, paneType: "events", view: "" }
const view = { plugin, paneType: "app", view: "view-1" }
const events = { type: "events", title: "Test events", resourceUri: app.resourceUri }
const board = { type: "board", title: "Board", resourceUri: "ui://test-events/board.html" }
const offer = { plugin, paneType: "events", title: events.title, resourceUri: events.resourceUri }
const createdAt = "2026-01-02T03:04:05.000Z"

function installed(changes = {}) {
  return {
    id: plugin,
    name: "Test Events",
    kind: "managed",
    enabled: true,
    catalogId: "dev.codevisor/test-events",
    createdAt,
    updatedAt: createdAt,
    authType: "none",
    transport: "stdio",
    command: "codevisor-plugin",
    args: ["dev.codevisor/test-events"],
    connectionState: "disconnected",
    toolCount: 3,
    capabilities: { panes: [events] },
    ...changes
  }
}

test("workspace tabs expose only their display record and resolve the plugin separately", () => {
  const summary = { id: "plugin:" + pane.id, kind: "plugin", title: "Recent events" }
  for (const [record, expected] of [
    [pane, identity],
    [appPane, view]
  ]) {
    assert.deepEqual(pluginSummary(record, "local"), summary)
    assert.deepEqual(pluginIdentity({ ...record, resourceServerId: "local" }, "local"), expected)
    assert.deepEqual(pluginSummary({ ...record, title: "" }, "local"), {
      ...summary,
      title: "Plugin"
    })
  }
  const other = { ...pane, providerId: "plugin:codevisor.git-diff", paneType: "diff" }
  assert.deepEqual(pluginIdentity(other, "local"), {
    plugin: "codevisor.git-diff",
    paneType: "diff",
    view: ""
  })
})

test("invalid or foreign records have neither a tab nor a launch identity", () => {
  for (const record of [
    null,
    ...[
      { id: "../other" },
      { id: "" },
      { providerId: "codevisor" },
      { providerId: "plugin:" },
      { providerId: "plugin: bad" },
      { providerId: "plugin-app" },
      { paneType: ".." },
      { paneType: "" },
      { resourceKind: "app-view" },
      { resourceId: "view-1" }
    ].map((change) => ({ ...pane, ...change })),
    ...[
      { resourceKind: "view" },
      { resourceId: "view-2" },
      { paneType: "events" },
      { metadata: "{" },
      { metadata: "null" },
      { metadata: app }
    ].map((change) => ({ ...appPane, ...change })),
    ...[pane, appPane].map((item) => ({ ...item, resourceServerId: "other" }))
  ]) {
    assert.equal(pluginIdentity(record, "local"), undefined)
    assert.equal(pluginSummary(record, "local"), undefined)
  }
})

function appIdentity(changes) {
  const metadata = JSON.stringify({ ...app, ...changes })
  return pluginIdentity({ ...appPane, metadata }, "local")
}

test("app resources require Swift's view fields and allow a missing machine", () => {
  for (const field of ["serverId", "serverName", "toolName", "resourceUri", "viewId"]) {
    for (const value of [undefined, "", 42])
      assert.equal(appIdentity({ [field]: value }), undefined)
  }
  assert.equal(appIdentity({ machineId: false }), undefined)
  assert.deepEqual(appIdentity({ machineId: undefined }), view)
  assert.deepEqual(appIdentity({ machineId: null }), view)
})

test("enabled capabilities preserve server and declaration order and discard unrelated fields", () => {
  const other = installed({
    id: "grafana",
    name: "Grafana",
    catalogId: undefined,
    transport: "http",
    url: "https://private.invalid",
    capabilities: { panes: [{ ...events, token: "private" }, board] }
  })
  assert.deepEqual(pluginOffers([other, installed()]), [
    { ...offer, plugin: "grafana" },
    { plugin: "grafana", paneType: "board", title: "Board", resourceUri: board.resourceUri },
    offer
  ])
})

test("opaque settings IDs round-trip through offers, saved providers and launch snapshots", () => {
  const id = "service/a ?#%"
  const list = [installed({ id, catalogId: undefined })]
  const [option] = pluginOffers(list)
  assert.deepEqual(option, { ...offer, plugin: id })
  const record = { ...pane, providerId: "plugin:" + option.plugin }
  const target = pluginIdentity(record, "local")
  assert.deepEqual(target, { ...identity, plugin: id })
  assert.equal(pluginOpening(list, target).plugin, id)
  assert.deepEqual(appIdentity({ serverId: id }), { ...view, plugin: id })
})

test("duplicates invalidate every match even when only one would pass validation", () => {
  for (const duplicate of [installed(), installed({ enabled: false }), { id: plugin }]) {
    const list = [installed(), duplicate]
    assert.deepEqual(pluginOffers(list), [])
    assert.equal(pluginOpening(list, identity), undefined)
    assert.equal(pluginOpening(list, view), undefined)
  }

  const list = [installed({ capabilities: { panes: [events, board, { type: "events" }] } })]
  assert.deepEqual(pluginOffers(list), [
    { plugin, paneType: "board", title: board.title, resourceUri: board.resourceUri }
  ])
  assert.equal(pluginOpening(list, identity), undefined)
})

test("malformed, missing, disabled and mismatched installations cannot be opened", () => {
  for (const list of [
    undefined,
    {},
    [null],
    [],
    ...[
      { enabled: false },
      { enabled: 1 },
      { id: ".." },
      { kind: "browserUse" },
      { name: "" },
      { name: "Bearer private" },
      { createdAt: undefined },
      { createdAt: "2026-02-30T00:00:00Z" },
      { catalogId: {} }
    ].map((change) => [installed(change)])
  ]) {
    assert.deepEqual(pluginOffers(list), [])
    assert.equal(pluginOpening(list, identity), undefined)
    assert.equal(pluginOpening(list, view), undefined)
  }
  for (const target of [
    null,
    { ...identity, plugin: "other" },
    { ...identity, paneType: "other" },
    { ...identity, view: undefined },
    { ...identity, view: "view-1" },
    { ...view, view: "../bad" }
  ])
    assert.equal(pluginOpening([installed()], target), undefined)
})

test("unsafe titles never reach tabs, offers or snapshots", () => {
  for (const title of [
    "Bearer private",
    "Ｐａｓｓｗｏｒｄ=private",
    "Key ghp_private",
    "sk-private",
    "sk_live_private",
    "Access Key: private",
    "-----BEGIN PRIVATE KEY-----",
    "a".repeat(32),
    "See https://private.invalid",
    "www.private.invalid",
    "ui://example",
    "hidden\u202e",
    "token: private",
    "test\nprivate",
    plugin
  ]) {
    assert.equal(pluginSummary({ ...pane, title }, "local").title, "Plugin")
    const list = [installed({ capabilities: { panes: [{ ...events, title }] } })]
    assert.deepEqual(pluginOffers(list), [])
    assert.equal(pluginOpening(list, identity), undefined)
  }
})

test("malformed declarations and credential-bearing identifiers or resources are unavailable", () => {
  for (const panes of [
    {},
    [null],
    ...[
      { title: " " },
      { type: 1 },
      { type: "bad/../path" },
      { type: "é".repeat(257) },
      { type: "https://private.invalid" },
      { type: "ghp_private" },
      { resourceUri: null },
      { resourceUri: "ui://" },
      { resourceUri: "https://private.invalid" },
      { resourceUri: "ui://user:pass@host/a" },
      { resourceUri: "ui://host/a?token=private" },
      { resourceUri: "ui://host/ghp_private" },
      { resourceUri: "ui://host/%73k-private" }
    ].map((change) => [{ ...events, ...change }])
  ]) {
    const list = [installed({ capabilities: { panes } })]
    assert.deepEqual(pluginOffers(list), [])
    assert.equal(pluginOpening(list, identity), undefined)
  }
})

test("ordinary revalidation tracks installation and target changes independently of runtime churn", () => {
  const snapshot = pluginOpening([installed()], identity)
  assert.deepEqual(snapshot, {
    ...offer,
    view: "",
    name: "Test Events",
    kind: "managed",
    enabled: true,
    catalogId: "dev.codevisor/test-events",
    createdAt
  })

  const next = installed({
    updatedAt: "2026-04-01T00:00:00.000Z",
    connectionState: "connected",
    detail: "private",
    args: ["private"],
    toolCount: 9,
    capabilities: { tools: [{ name: "private" }], panes: [board, { ...events }] }
  })
  assert.deepEqual(pluginOpening([next], identity), snapshot)
  for (const change of [
    { name: "Events" },
    { catalogId: "dev.example/events" },
    { createdAt: next.updatedAt },
    { capabilities: { panes: [{ ...events, title: "Renamed" }] } },
    { capabilities: { panes: [{ ...events, resourceUri: board.resourceUri }] } }
  ])
    assert.notDeepEqual(pluginOpening([{ ...next, ...change }], identity), snapshot)
})

test("app views revalidate the installation without depending on a declared app pane", () => {
  const list = [installed({ capabilities: undefined })]
  const snapshot = pluginOpening(list, view)
  assert.deepEqual(snapshot, {
    ...view,
    name: "Test Events",
    kind: "managed",
    enabled: true,
    catalogId: "dev.codevisor/test-events",
    createdAt
  })
  const ordinary = { ...view, view: "" }
  assert.equal(pluginOpening(list, ordinary), undefined)
  list[0].capabilities = { panes: [{ ...events, type: "app" }] }
  assert.deepEqual(pluginOpening(list, view), snapshot)
  assert.equal(pluginOpening(list, ordinary).resourceUri, events.resourceUri)
  list[0].createdAt = "2026-04-01T00:00:00Z"
  assert.notDeepEqual(pluginOpening(list, view), snapshot)
})
