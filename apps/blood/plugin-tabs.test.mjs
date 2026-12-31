import assert from "node:assert/strict"
import { mkdir, rename } from "node:fs/promises"
import { test } from "node:test"

import { chat, createdAt } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { launchUrl, pluginMutation, pluginRoute } from "./plugin-launch.mjs"
import { pluginTabs } from "./plugin-tabs.mjs"
import { projectNavigation } from "./workspaces.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const list = "@plugin-list:workspace"
const launch = "plugins/aurora/panes/board/token"
const saved = {
  id: "pane-1",
  providerId: "plugin:aurora",
  paneType: "board",
  title: "Sprint overview",
  workspaceId: "workspace",
  position: "z",
  createdAt
}
const app = {
  ...saved,
  id: "pane-2",
  providerId: "plugin-app",
  paneType: "app",
  resourceKind: "app-view",
  resourceId: "document",
  metadata: JSON.stringify({
    viewId: "document",
    serverId: "aurora",
    serverName: "Aurora",
    toolName: "present",
    resourceUri: "ui://aurora/main.html"
  })
}

function services() {
  const pane = { type: "board", title: "Sprint overview", resourceUri: "ui://aurora/main.html" }
  const installed = {
    id: "aurora",
    name: "Aurora",
    kind: "managed",
    createdAt,
    enabled: true,
    capabilities: { panes: [pane] }
  }
  const overlays = { namespace: "mcp-overlays", entries: [] }
  return { pane, installed, overlays }
}

function reply(view = "") {
  return {
    url: view
      ? "/v1/plugins/apps/" + view + "?token=fixture.value"
      : "/v1/plugins/panes/fixture.value/",
    expiresAt: new Date(Date.now() + 600000).toISOString()
  }
}

async function setup(t, initial = []) {
  const { root } = await localServer(t)
  const { navigation } = chat(root)
  navigation.panes.push(...structuredClone(initial))
  const info = { id: "local", kind: "local", name: "Mac" }
  const view = projectNavigation(info, navigation)
  const { pane, installed, overlays } = services()
  const pages = { navigation, mcps: [installed], "sync/mcp-overlays": overlays }
  const writes = []
  const reads = []
  const actions = {}
  const get = (path) => {
    reads.push(path)
    return structuredClone(pages[path])
  }
  const write = async (method, path, body) => {
    writes.push({ method, path, body })
    if (actions[method]) return actions[method](path, body)
    if (method === "PUT") {
      assert.equal(path, "workspaces/workspace/panes/" + body.id)
      const value = { ...body, workspaceId: "workspace", position: "z", createdAt }
      navigation.panes.push(value)
      navigation.eventCursor++
      return structuredClone(value)
    }
    assert.equal(method, "POST")
    if (path.endsWith("/close")) {
      const index = navigation.panes.findIndex(
        (row) => path === "workspaces/workspace/panes/" + row.id + "/close"
      )
      assert.ok(index >= 0)
      navigation.panes.splice(index, 1)
      navigation.eventCursor++
      return {}
    }
    return reply(path === launch ? "" : "document")
  }
  const reader = pluginTabs({ info, view, routes: view.routes, navigation }, get, write, 8142)
  const workspace = view.workspaces.find((row) => row.id === "workspace")
  return {
    reader,
    workspace,
    root,
    navigation,
    writes,
    reads,
    actions,
    pages,
    pane,
    overlays,
    installed
  }
}

async function choose(s) {
  const answer = await s.reader(list)
  assert.equal(answer.ok, true)
  assert.equal(answer.entries.length, 1)
  const [row] = answer.entries
  assert.deepEqual(row, { id: row.id, title: s.pane.title, kind: "plugin-offer" })
  assert.match(row.id, /^plugin-offer:[a-f0-9-]{36}$/)
  return row.id.slice("plugin-offer:".length)
}

test("plugin tabs only launch after the selected pane is persisted and the installation rechecked", async (t) => {
  const s = await setup(t)
  assert.equal(s.workspace.plugin_access, true)
  assert.deepEqual(s.reads, [])
  const pane = await choose(s)
  assert.deepEqual(s.writes, [])
  const create = "@plugin-create:" + pane
  assert.deepEqual(await s.reader(create), {
    route: create,
    ok: true,
    entries: [{ id: "plugin:" + pane, kind: "plugin", title: s.pane.title, plugin_access: true }]
  })
  assert.deepEqual(s.writes, [
    {
      method: "PUT",
      path: "workspaces/workspace/panes/" + pane,
      body: { id: pane, providerId: "plugin:aurora", paneType: "board", title: s.pane.title }
    }
  ])
  await assert.rejects(s.reader(create))
  const open = "@plugin-open:" + pane + ":dark"
  const result = await s.reader(open)
  assert.deepEqual(Object.keys(result), ["route", "ok", "plugin_start"])
  assert.equal(result.route, open)
  assert.deepEqual(JSON.parse(result.plugin_start), {
    pane,
    plugin: "aurora",
    workspace: "workspace",
    cwd: s.root,
    view: "",
    url: "http://127.0.0.1:8142/v1/plugins/panes/fixture.value/?theme=dark&platform=desktop&displayMode=fullscreen&modes=fullscreen"
  })
  assert.deepEqual(s.writes[1], {
    method: "POST",
    path: launch,
    body: { workspaceId: "workspace", themeMode: "dark" }
  })
  const check = "@plugin-check:" + pane
  assert.deepEqual(await s.reader(check), { route: check, ok: true })
  assert.equal(s.writes.length, 2)
  assert.equal(JSON.stringify(s.workspace).includes("fixture.value"), false)
})

test("stored plugin app views launch by view id and re-open with the same resource under a fresh pane", async (t) => {
  const s = await setup(t, [app])
  assert.deepEqual(
    s.workspace.tabs.find((tab) => tab.kind === "plugin"),
    {
      id: "plugin:pane-2",
      title: app.title,
      kind: "plugin",
      plugin_access: true
    }
  )
  const { plugin_start } = await s.reader("@plugin-open:pane-2:light")
  const opened = JSON.parse(plugin_start)
  assert.equal(opened.view, "document")
  const url = new URL(opened.url)
  assert.equal(url.pathname, "/v1/plugins/apps/document")
  assert.equal(url.searchParams.get("theme"), "light")
  assert.ok(url.searchParams.get("locale"))
  assert.equal(s.writes[0].path, "plugins/apps/document/token")
  assert.equal((await s.reader("@plugin-close:pane-2")).ok, true)
  await assert.rejects(s.reader("@plugin-open:pane-2:dark"))
  await assert.rejects(s.reader("@plugin-close:pane-2"))
  const reopened = await s.reader("@plugin-reopen:pane-2")
  const fresh = reopened.entries[0].id.slice("plugin:".length)
  assert.notEqual(fresh, app.id)
  assert.deepEqual(s.navigation.panes.at(-1), { ...app, id: fresh })
  await assert.rejects(s.reader("@plugin-reopen:pane-2"))
  assert.equal(s.writes.length, 3)
})

test("opening a new list revokes prior plugin choices and unknown requests never post", async (t) => {
  const s = await setup(t)
  const gone = await choose(s)
  await choose(s)
  for (const verb of ["create", "check", "open", "reopen", "close"]) {
    await assert.rejects(
      s.reader("@plugin-" + verb + ":" + gone + (verb === "open" ? ":light" : ""))
    )
  }
  assert.deepEqual(s.writes, [])
})

test("plugin discovery honors the local machine overlay without probing disabled plugins", async (t) => {
  const s = await setup(t, [saved])
  const block = { key: "enable|local|Aurora", value: { enabled: false } }
  s.overlays.entries.push(block)
  assert.deepEqual((await s.reader(list)).entries, [])
  await assert.rejects(s.reader("@plugin-open:pane-1:light"))
  block.key = "enable|elsewhere|Aurora"
  await choose(s)
  s.overlays.namespace = "other"
  await assert.rejects(s.reader(list))
  assert.deepEqual(s.writes, [])
})

for (const [label, change] of [
  [
    "an updated installation",
    (s) => {
      s.installed.createdAt = "2026-07-10T17:33:10.000Z"
    }
  ],
  [
    "a replaced resource",
    (s) => {
      s.pane.resourceUri = "ui://aurora/next.html"
    }
  ],
  [
    "an earlier event cursor",
    (s) => {
      s.navigation.eventCursor--
    }
  ],
  [
    "an archived workspace",
    (s) => {
      s.navigation.workspaces[0].isArchived = true
    }
  ],
  [
    "a different checkout",
    (s) => {
      s.navigation.workspaces[0].defaultCheckoutId = "other"
    }
  ],
  [
    "the plugin being disabled",
    (s) => {
      s.installed.enabled = false
    }
  ]
]) {
  test("an offer does not survive " + label, async (t) => {
    const s = await setup(t)
    const choice = await choose(s)
    change(s)
    await assert.rejects(s.reader("@plugin-create:" + choice))
    assert.deepEqual(s.writes, [])
  })
}

test("new plugin tabs reject an on-disk checkout replacement between offer and selection", async (t) => {
  const s = await setup(t)
  const choice = await choose(s)
  await rename(s.root, s.root + "-old")
  await mkdir(s.root)
  await rename(s.root + "-old", s.root + "/previous")
  await assert.rejects(s.reader("@plugin-create:" + choice))
  assert.deepEqual(s.writes, [])
})

test("plugin creation never launches on an unconfirmed pane write", async (t) => {
  const s = await setup(t)
  const id = await choose(s)
  s.actions.PUT = (_, body) => ({ ...body, createdAt, workspaceId: "workspace" })
  await assert.rejects(s.reader("@plugin-create:" + id))
  await assert.rejects(s.reader("@plugin-open:" + id + ":dark"))
  assert.equal(s.writes.length, 1)
})

test("plugin launches with changed ownership or installation during the request discard their URLs", async (t) => {
  const s = await setup(t, [saved, app])
  s.actions.POST = () => {
    s.navigation.panes.at(-1).resourceId = "different"
    return reply("document")
  }
  await assert.rejects(s.reader("@plugin-open:pane-2:light"))
  await assert.rejects(s.reader("@plugin-close:pane-2"))
  s.actions.POST = () => {
    s.installed.enabled = false
    return reply()
  }
  await assert.rejects(s.reader("@plugin-open:pane-1:dark"))
  assert.equal(s.writes.length, 2)
})

test("an overlapping plugin operation cannot race the close or repeat a token request", async (t) => {
  const s = await setup(t, [saved])
  const gate = Promise.withResolvers()
  s.actions.POST = () => gate.promise
  const first = s.reader("@plugin-open:pane-1:dark")
  await assert.rejects(s.reader("@plugin-close:pane-1"))
  await assert.rejects(s.reader("@plugin-open:pane-1:dark"))
  gate.resolve(reply())
  assert.equal((await first).ok, true)
  assert.equal(s.writes.length, 1)
})

test("launch URLs must match the exact local view, route, lifetime and query contract", () => {
  const valid = reply()
  for (const url of [
    "https://outside.invalid/v1/plugins/panes/a.b/",
    "/v1/plugins/panes/a.b/?theme=light",
    "/v1/plugins/panes/a.b/c/",
    "/v1/plugins/panes/../",
    "/v1/plugins/apps/document?token=a.b"
  ])
    assert.equal(launchUrl({ ...valid, url }, 4242, "", "dark"), undefined)
  assert.equal(launchUrl(valid, 0, "", "dark"), undefined)
  assert.equal(launchUrl(reply("a"), 8142, "b", "light"), undefined)
  for (const expiresAt of ["invalid", "2001-01-01T00:00:00Z", "3001-01-01T00:00:00Z"]) {
    assert.equal(launchUrl({ ...valid, expiresAt }, 8142, "", "light"), undefined)
  }
})

test("plugin reader commands and writes have narrow contracts", () => {
  for (const route of [
    "@plugin-list:w:light",
    "@plugin-open:w",
    "@plugin-close:w:dark",
    "@plugin-check:w:",
    "@plugin-create:../w",
    "@plugin-deploy:w"
  ])
    assert.equal(pluginRoute(route), undefined)
  const body = { workspaceId: "workspace", themeMode: "dark" }
  assert.deepEqual(pluginMutation("POST", launch, body), { status: 200 })
  assert.deepEqual(pluginMutation("POST", "workspaces/w/panes/p/close"), {
    status: 200,
    payload: {}
  })
  assert.throws(() => pluginMutation("GET", launch, body))
  assert.throws(() => pluginMutation("POST", launch, { ...body, url: "http://other.invalid/" }))
  assert.throws(() => pluginMutation("POST", launch, { ...body, workspaceId: "../" }))
  assert.throws(() => pluginMutation("POST", "plugins/../panes/item/token", body))
  assert.throws(() => pluginMutation("POST", "workspaces/w/panes/p/close", {}))
})

test("installed plugin panes only run in an interactive Mac reader", async (t) => {
  const routes = {}
  const mac = process.platform === "darwin"
  const server = await (mac ? managedServer : localServer)(t, { routes })
  const { installed, overlays } = services()
  server.pages.get("/v1/navigation").panes.push(saved)
  server.pages.set("/v1/mcps", [installed])
  server.pages.set("/v1/sync/mcp-overlays", overlays)
  routes["POST /v1/" + launch] = () => ({ status: 200, body: reply() })
  const open = "@plugin-open:pane-1:light"
  let restricted
  if (mac) restricted = await managedClient(server.home, "read-only")
  else restricted = await worktree(server.root, { live: true })
  t.after(() => restricted.close())
  const workspace = restricted.snapshot.workspaces[0]
  assert.equal(workspace.plugin_access, undefined)
  assert.equal((await restricted.open(open).catch(() => ({}))).ok === true, false)
  assert.equal(server.requests.includes("GET /v1/mcps"), false)
  if (mac) {
    const local = await managedClient(server.home, "interactive")
    t.after(() => local.close())
    assert.equal(local.snapshot.workspaces[0].plugin_access, true)
    assert.equal((await local.open(open)).ok, true)
    assert.deepEqual(
      server.requests.filter((path) => !path.startsWith("GET ")),
      ["POST /v1/" + launch]
    )
  }
})
