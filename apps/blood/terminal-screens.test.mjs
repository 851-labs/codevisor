import assert from "node:assert/strict"
import { test } from "node:test"

import { createdAt, sessionId } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { captureSocket } from "./terminal-socket-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const attach = "POST /v1/terminals"
const read = "GET /v1/terminals/runtime/screen?format=text"
const route = "@terminal:shell"
const refresh = "@terminal-refresh:shell"

async function setup(t, { mode = "interactive", pane = {}, initialize } = {}) {
  const routes = {}
  const portable = process.platform === "win32"
  const server = await (portable ? localServer : managedServer)(t, { routes })
  const navigation = server.pages.get("/v1/navigation")
  const tab = {
    id: "shell",
    paneType: "terminal",
    workspaceId: "workspace",
    providerId: "codevisor",
    resourceKind: "terminal",
    resourceId: "shell-session",
    title: "Build",
    position: "z",
    createdAt,
    ...pane
  }
  navigation.panes.push(tab)
  initialize?.(navigation, tab)
  const runtime = {
    terminalId: "runtime",
    websocketPath: "/v1/terminals/runtime/socket",
    nextOutputSeq: 0
  }
  const screen = { format: "text", screen: "Codevisor\n$ npm test\n" }
  const writes = []
  routes[attach] = (body) => {
    writes.push(body)
    return { status: 201, body: runtime }
  }
  routes[read] = () => ({ status: 200, body: screen })
  let client
  if (portable) client = await worktree(server.root, { live: mode === "interactive" })
  else client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const view = client.snapshot.workspaces
    .find((w) => w.id === "workspace")
    .tabs.find((item) => item.id === "terminal:" + tab.id)
  const calls = () =>
    server.requests.filter((req) => req.includes("/terminals") || !req.startsWith("GET "))
  return {
    navigation,
    tab,
    root: server.root,
    open: client.open,
    screen,
    runtime,
    writes,
    routes,
    calls,
    view
  }
}

test("viewing an existing terminal attaches once and refreshes text without shell input", async (t) => {
  const { root, open, calls, screen, writes, view } = await setup(t)
  assert.equal(view.terminal_access, true)
  assert.doesNotMatch(JSON.stringify(view), /shell-session|runtime/)
  assert.deepEqual(calls(), [])
  await assert.rejects(open(refresh))
  assert.deepEqual(await open(route), {
    route,
    ok: true,
    terminal: { text: screen.screen, truncated: false }
  })
  screen.screen = "✅ passed\n"
  assert.deepEqual(await open(refresh), {
    route: refresh,
    ok: true,
    terminal: { text: screen.screen, truncated: false }
  })
  assert.deepEqual(writes, [
    { sessionId: "shell-session", cwd: root, cols: 80, rows: 24, attachOnly: true }
  ])
  assert.deepEqual(calls(), [attach, read, read])
})

test("a pane without a separate resource uses its pane ID", async (t) => {
  const { open, writes } = await setup(t, { pane: { resourceId: null, checkoutId: "checkout" } })
  await open(route)
  assert.equal(writes[0].sessionId, "shell")
})

test("browsing allows terminal summaries but never resolves, reads or creates shells", async (t) => {
  const { open, view, calls } = await setup(t, { mode: "read-only" })
  assert.equal(view.kind, "terminal")
  assert.equal(view.terminal_access, undefined)
  await assert.rejects(open(route))
  await assert.rejects(open(refresh))
  await assert.rejects(open(compose))
  await assert.rejects(open(keys))
  await assert.rejects(open(keyRequest("unknown", "Up")))
  await assert.rejects(open(inputRequest("unknown")))
  assert.deepEqual(calls(), [])
})

test("only scoped panes can be attached", async (t) => {
  const { open, calls } = await setup(t)
  for (const query of [
    "@terminal:shell-session",
    "@terminal:runtime",
    "@terminal:../shell",
    "@terminal:pane",
    "@terminal:shell?cwd=x"
  ])
    await assert.rejects(open(query))
  assert.deepEqual(calls(), [])
})

for (const [title, pane] of Object.entries({
  installer: { metadata: '{"attachOnly":true}' },
  remote: { resourceServerId: "foreign" },
  checkout: { checkoutId: "gone" },
  key: { resourceId: "../remote" },
  provider: { providerId: "external" }
}))
  test("terminal access excludes " + title + " mismatches", async (t) => {
    const { open, calls, view } = await setup(t, { pane })
    assert.equal(view?.terminal_access, undefined)
    await assert.rejects(open(route))
    assert.deepEqual(calls(), [])
  })

for (const [title, change] of Object.entries({
  duplicate: (n, p) => n.panes.push({ ...p, id: "another", resourceId: "SHELL-SESSION" }),
  resource: (_, p) => (p.resourceId = "swapped"),
  archive: (n) => (n.workspaces[0].isArchived = true),
  workspace: (n) => (n.workspaces[0].createdAt = "later"),
  checkout: (n) => (n.checkouts[0].createdAt = "later"),
  pane: (_, p) => (p.createdAt = "later"),
  project: (n) => (n.projects[0].createdAt = "later")
}))
  test("a changed terminal " + title + " prevents refresh or reattachment", async (t) => {
    const { open, navigation, tab, calls } = await setup(t)
    await open(route)
    change(navigation, tab)
    await assert.rejects(open(refresh))
    await assert.rejects(open(route))
    assert.deepEqual(calls(), [attach, read])
  })

test("a reassigned pane during attachment stops before reading any output", async (t) => {
  const { open, routes, tab, runtime, calls } = await setup(t)
  routes[attach] = () => {
    tab.resourceId = "replacement"
    return { status: 201, body: runtime }
  }
  await assert.rejects(open(route))
  assert.deepEqual(calls(), [attach])
})

test("only current screen results are published and failures require an explicit retry", async (t) => {
  const { open, routes, tab, screen, calls } = await setup(t)
  routes[read] = () => {
    tab.resourceId = "replacement"
    return { status: 200, body: screen }
  }
  await assert.rejects(open(route))
  tab.resourceId = "shell-session"
  await assert.rejects(open(refresh))
  assert.deepEqual(calls(), [attach, read])
})

test("bad receipts, missing sessions and raw terminal frames never reach the screen", async (t) => {
  const { open, routes, screen, runtime, calls } = await setup(t)
  runtime.websocketPath = "https://example.org"
  await assert.rejects(open(route))
  runtime.websocketPath = "/v1/terminals/runtime/socket"
  runtime.nextOutputSeq = -1
  await assert.rejects(open(route))
  runtime.nextOutputSeq = 1
  screen.format = "vt"
  await assert.rejects(open(route))
  routes[attach] = () => ({ status: 404, body: {} })
  await assert.rejects(open(route))
  assert.deepEqual(calls(), [attach, attach, attach, read, attach])
})

test("terminal scrollback keeps complete UTF-8 suffixes and a bounded number of rows", async (t) => {
  const { open, screen } = await setup(t)
  screen.screen = "🔥".repeat(20000) + "x"
  const a = (await open(route)).terminal
  assert.equal(a.truncated, true)
  assert.equal(a.text, "🔥".repeat(16383) + "x")
  screen.screen = "older\n".repeat(600) + "newest"
  assert.deepEqual((await open(refresh)).terminal, {
    truncated: true,
    text: "older\n".repeat(499) + "newest"
  })
  screen.screen = "line\r\n\tλ\u001b\u202e\0"
  assert.equal((await open(refresh)).terminal.text, "line\n\tλ���")
})

const compose = "@terminal-compose:shell"
const input = "@terminal-input"
const changed = { route: input, ok: false, reason: "changed" }

function inputRequest(ticket, text = "echo café") {
  return input + ":" + JSON.stringify({ ticket, text })
}

async function typing(t) {
  const fixture = await setup(t)
  fixture.runtime.nextOutputSeq = 7
  await fixture.open(route)
  const { terminal } = await fixture.open(compose)
  assert.equal(terminal.text, fixture.screen.screen)
  assert.match(terminal.input_ticket, /^[\da-f-]{36}$/)
  return { ...fixture, ticket: terminal.input_ticket }
}

test("terminal input sends a single line over the checked local socket without claiming size", async (t) => {
  const { open, ticket, writes } = await typing(t)
  const { urls, frames, closed } = captureSocket(t, {
    sent(socket) {
      const bytes = new Uint8Array(10)
      bytes[0] = 1
      socket.frame(bytes.buffer)
      socket.frame({ type: "ack", seq: 0, clientSeq: 1 })
    }
  })
  const line = inputRequest(ticket)
  const [first, duplicate] = await Promise.all([open(line), open(line)])
  assert.deepEqual(first, { route: input, ok: true, reason: "sent" })
  assert.deepEqual(duplicate, changed)
  assert.equal(urls.length, 1)
  assert.match(
    urls[0],
    /^ws:\/\/127\.0\.0\.1:\d+\/v1\/terminals\/runtime\/socket\?protocol=2&lastOutputSeq=6$/
  )
  assert.deepEqual(closed, urls)
  assert.equal(frames.length, 1)
  const [{ clientId, ...body }] = frames
  assert.match(clientId, /^[\da-f-]{36}$/)
  assert.deepEqual(body, { type: "input", clientSeq: 1, data: "echo café\r", claim: false })
  assert.ok(writes.every((write) => write.attachOnly === true))
})

test("terminal input validates one printable UTF-8 line and never includes its contents in failures", async (t) => {
  const { open, ticket, calls } = await typing(t)
  const before = calls()
  for (const text of [
    "",
    " ",
    "a\nb",
    "a\rb",
    "a\0b",
    "a\tb",
    "a\x1bb",
    "a\u202eb",
    "a\u2028b",
    "a\ud800",
    "é".repeat(2049),
    {},
    null
  ]) {
    assert.deepEqual(await open(inputRequest(ticket, text)), changed)
  }
  assert.deepEqual(await open(inputRequest("wrong")), changed)
  assert.deepEqual(await open(input + ":{"), changed)
  assert.deepEqual(calls(), before)
})

for (const [name, change] of Object.entries({
  pane: ({ tab }) => {
    tab.resourceId = "other"
  },
  runtime: ({ runtime }) => {
    runtime.terminalId = "new"
    runtime.websocketPath = "/v1/terminals/new/socket"
  },
  sequence: ({ runtime }) => {
    runtime.nextOutputSeq++
  },
  output: ({ screen }) => {
    screen.screen = "different"
  },
  refresh: async ({ open }) => {
    await open(refresh)
  }
})) {
  test("terminal input is invalidated by a change in " + name, async (t) => {
    const server = await typing(t)
    const { urls } = captureSocket(t, {})
    await change(server)
    assert.deepEqual(await server.open(inputRequest(server.ticket)), changed)
    assert.deepEqual(urls, [])
  })
}

test("output during socket setup invalidates input even after an earlier successful review", async (t) => {
  const { open, ticket } = await typing(t)
  const { frames } = captureSocket(t, { before: (socket) => socket.frame(new ArrayBuffer(10)) })
  assert.deepEqual(await open(inputRequest(ticket)), changed)
  assert.deepEqual(frames, [])
})

test("a changed checkout during the socket handshake blocks terminal input", async (t) => {
  const { open, ticket, navigation } = await typing(t)
  const { frames } = captureSocket(t, {
    before() {
      navigation.checkouts[0].createdAt = "changed"
    }
  })
  assert.deepEqual(await open(inputRequest(ticket)), changed)
  assert.deepEqual(frames, [])
})

for (const [name, sent] of Object.entries({
  disconnect: (socket) => socket.close(),
  error: (socket) => socket.frame({ type: "error", seq: 0, message: "private" }),
  mismatch: (socket) => socket.frame({ type: "ack", seq: 0, clientSeq: 2 })
})) {
  test("terminal " + name + " after sending is uncertain and never retried", async (t) => {
    const { open, ticket } = await typing(t)
    const { frames } = captureSocket(t, { sent })
    const line = inputRequest(ticket)
    assert.deepEqual(await open(line), { route: input, ok: false, reason: "uncertain" })
    assert.deepEqual(await open(line), changed)
    assert.equal(frames.length, 1)
  })
}

const paneId = "cf37c463-b52e-416f-97c4-779837d8e077"
const swiftKey = sessionId.toUpperCase() + ":" + paneId.toUpperCase()
const swiftRoute = "@terminal:" + paneId

test("Swift terminal pairs preserve exact runtime key casing while matching canonical pane IDs", async (t) => {
  const { open, view, writes, root, navigation, calls } = await setup(t, {
    pane: { id: paneId, resourceId: swiftKey }
  })
  assert.ok(view.terminal_access)
  assert.equal((await open(swiftRoute)).ok, true)
  assert.deepEqual(writes, [
    { sessionId: swiftKey, cwd: root, cols: 80, rows: 24, attachOnly: true }
  ])
  const before = calls()
  navigation.sessions[0].createdAt = "2026-10-20T11:00:00.000Z"
  await assert.rejects(open("@terminal-refresh:" + paneId))
  assert.deepEqual(calls(), before)
})

for (const [reason, change] of [
  ["foreign prefix", (_nav, pane) => (pane.resourceId = paneId + ":" + paneId)],
  ["foreign suffix", (_nav, pane) => (pane.resourceId = sessionId + ":" + sessionId)],
  ["background command", (_nav, pane) => (pane.resourceId = sessionId + ":bg:" + paneId)],
  ["moved checkout", (nav) => (nav.sessions[0].checkoutId = "other")],
  ["foreign workspace", (nav) => (nav.sessions[0].workspaceId = "other")],
  [
    "duplicate owner",
    (nav) => nav.sessions.push({ ...nav.sessions[0], id: sessionId.toUpperCase() })
  ],
  [
    "duplicate resource",
    (nav) =>
      nav.panes.push({ ...nav.panes.at(-1), id: "other", resourceId: swiftKey.toLowerCase() })
  ]
]) {
  test("Swift terminal rejects " + reason, async (t) => {
    const { open, calls } = await setup(t, {
      pane: { id: paneId, resourceId: swiftKey },
      initialize: change
    })
    await assert.rejects(open(swiftRoute))
    assert.deepEqual(calls(), [])
  })
}

const keys = "@terminal-keys:shell"

function keyRequest(ticket, key) {
  return input + ":" + JSON.stringify({ ticket, key })
}

test("terminal keys each send one exact input frame without adding a newline or claiming size", async (t) => {
  const { open, runtime } = await setup(t)
  const { frames, closed } = captureSocket(t, {
    sent(socket) {
      socket.frame({ type: "ack", seq: 0, clientSeq: 1 })
    }
  })
  runtime.nextOutputSeq = 8
  await open(route)
  const names = {
    Up: "\u001b[A",
    Down: "\u001b[B",
    Left: "\u001b[D",
    Right: "\u001b[C",
    Tab: "\t",
    Esc: "\u001b",
    Space: " ",
    Backspace: "\u007f",
    "Ctrl-C": "\u0003",
    "Ctrl-D": "\u0004",
    Return: "\r"
  }
  for (const [name, data] of Object.entries(names)) {
    const checked = await open(keys)
    const request = keyRequest(checked.terminal.input_ticket, name)
    const count = frames.length
    assert.deepEqual(await open(request), { route: input, ok: true, reason: "sent" })
    assert.deepEqual(await open(request), changed)
    assert.equal(frames.length, count + 1)
    const { clientId, ...frame } = frames.at(-1)
    assert.match(clientId, /^[\da-f-]{36}$/)
    assert.deepEqual(frame, { type: "input", clientSeq: 1, claim: false, data })
  }
  assert.equal(closed.length, frames.length)
})

test("a terminal key review cannot authorize a line, raw bytes, another screen or prototype keys", async (t) => {
  const { open, ticket, screen } = await typing(t)
  const { urls } = captureSocket(t, {})
  assert.deepEqual(await open(keyRequest(ticket, "Ctrl-C")), changed)
  const id = (await open(keys)).terminal.input_ticket
  assert.deepEqual(await open(inputRequest(id)), changed)
  for (const key of [
    "",
    "toString",
    "__proto__",
    "constructor",
    "right",
    "Return\n",
    "\u001b",
    ["Right"],
    null,
    1
  ]) {
    assert.deepEqual(await open(keyRequest(id, key)), changed)
  }
  assert.deepEqual(
    await open(input + ":" + JSON.stringify({ ticket: id, key: "Up", text: "extra" })),
    changed
  )
  screen.screen = "another prompt"
  assert.deepEqual(await open(keyRequest(id, "Return")), changed)
  assert.deepEqual(urls, [])
})

test("a lost interrupt acknowledgement never triggers a second key press", async (t) => {
  const { open } = await typing(t)
  const { frames } = captureSocket(t, { sent: (socket) => socket.close() })
  const request = keyRequest((await open(keys)).terminal.input_ticket, "Ctrl-C")
  assert.deepEqual(await open(request), { route: input, ok: false, reason: "uncertain" })
  assert.deepEqual(await open(request), changed)
  assert.deepEqual(
    frames.map((frame) => frame.data),
    ["\u0003"]
  )
})
