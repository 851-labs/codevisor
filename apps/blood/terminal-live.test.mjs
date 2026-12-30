import assert from "node:assert/strict"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"

import { serveReader } from "./reader.mjs"
import { worktreeRecord } from "./records.mjs"
import { setup } from "./terminal-fixture.mjs"
import { captureSocket } from "./terminal-socket-fixture.mjs"

const route = "@terminal-live"
const attach = "POST /v1/terminals"
const initial = {
  action: "open",
  tab: "terminal:shell",
  visit: 1,
  serial: 1,
  key: "",
  cols: 80,
  rows: 24,
  focused: true,
  input: ""
}

function poll(key, serial, changes = {}) {
  return { ...initial, action: "poll", key, serial, ...changes }
}

function line(message) {
  return route + ":" + JSON.stringify(message)
}

function base64(bytes) {
  return Buffer.from(bytes).toString("base64")
}

function binary(seq, bytes, type = 1) {
  const payload = Buffer.from(bytes)
  const frame = new ArrayBuffer(9 + payload.length)
  const header = new DataView(frame)
  header.setUint8(0, type)
  header.setBigUint64(1, BigInt(seq))
  new Uint8Array(frame, 9).set(payload)
  return frame
}

function frameTypes(frames) {
  return frames.map((frame) => frame.type)
}

function inputs(frames) {
  return frames.filter((frame) => frame.type === "input").map((frame) => frame.data)
}

async function exchange(client, ...messages) {
  const input = Readable.from(messages.map((message) => line(message) + "\n"))
  const output = new PassThrough()
  const parts = []
  output.on("data", (chunk) => parts.push(chunk))
  try {
    await serveReader("{}", client.open, {}, input, output)
  } finally {
    input.destroy()
    output.destroy()
  }
  const lines = Buffer.concat(parts).toString().split("\n")
  assert.equal(lines.shift(), "{}")
  assert.equal(lines.pop(), "")
  assert.equal(lines.length, messages.length)
  return lines.map((value) => JSON.parse(value))
}

function success(reply, request, { status = "ready", data = "", more = false } = {}) {
  const { serial, visit } = request
  const key = request.action === "open" ? reply.console?.key : request.key
  assert.match(key, /\S/)
  assert.deepEqual(reply, { route, ok: true, console: { serial, visit, key, status, more, data } })
  return key
}

function failure(reply, request, status) {
  if (reply.console === undefined) {
    assert.deepEqual(reply, { route, ok: false })
    return
  }
  const { serial, visit, key } = request
  if (!status) assert.ok(["failed", "changed"].includes(reply.console.status))
  assert.deepEqual(reply, {
    route,
    ok: false,
    console: { serial, visit, key, status: status ?? reply.console.status, more: false, data: "" }
  })
}

async function fixture(t, { before, onInput, ...options } = {}) {
  const server = await setup(t, options)
  const sockets = []
  const frames = []
  const capture = captureSocket(t, {
    before(socket) {
      sockets.push(socket)
      before?.(socket, server)
    },
    sent(socket) {
      const frame = capture.frames.at(-1)
      if (frame.type === "ping") return socket.frame({ type: "pong", seq: 0, t: frame.t })
      frames.push(frame)
      if (frame.type === "input" && onInput) return onInput(socket, frame)
      return socket.frame({ type: "ack", seq: 0, clientSeq: frame.clientSeq })
    }
  })
  const send = (message) => server.client.open(line(message))
  async function ready(message = initial) {
    return success(await send(message), message)
  }
  return { ...server, send, ready, sockets, frames, urls: capture.urls, closed: capture.closed }
}

test("the reader attaches once and delivers replay, reset and raw output in wire order", async (t) => {
  const s = await fixture(t, {
    before(socket) {
      socket.frame(binary(1, "é"))
      socket.frame(binary(2, "", 2))
      socket.frame(binary(3, [0, 255, 27]))
    }
  })
  s.runtime.nextOutputSeq = 3
  const [opened] = await exchange(s.client, initial)
  const replay = [3, 0, 0, 0, 2, 195, 169]
  const reset = [2, 0, 0, 0, 0]
  const live = [1, 0, 0, 0, 3, 0, 255, 27]
  const key = success(opened, initial, { data: base64([...replay, ...reset, ...live]) })

  s.sockets[0].frame(binary(4, "\r\n"))
  const next = poll(key, 2)
  const idle = poll(key, 3)
  const [output, empty] = await exchange(s.client, next, idle)
  success(output, next, { data: base64([1, 0, 0, 0, 2, 13, 10]) })
  success(empty, idle)

  const { port } = worktreeRecord(s.root)
  assert.deepEqual(s.urls, [
    `ws://127.0.0.1:${port}/v1/terminals/runtime/socket?protocol=2&lastOutputSeq=0`
  ])
  assert.deepEqual(s.calls(), [attach])
  assert.deepEqual(s.writes, [
    { sessionId: "shell-session", cwd: s.root, cols: 80, rows: 24, attachOnly: true }
  ])
  assert.deepEqual(frameTypes(s.frames), ["resize", "focus"])
})

test("a split reset continues as replay and reports exit only with the last bytes", async (t) => {
  const s = await fixture(t)
  const key = await s.ready()
  const batch = Buffer.alloc(131072, 65)
  s.sockets[0].frame(binary(1, Buffer.concat([batch, Buffer.from([0, 255])]), 2))
  s.sockets[0].frame({ type: "exit", seq: 2, exitCode: 0 })

  const first = poll(key, 2)
  const last = poll(key, 3)
  const header = Buffer.from([2, 0, 2, 0, 0])
  success(await s.send(first), first, { more: true, data: base64(Buffer.concat([header, batch])) })
  success(await s.send(last), last, { status: "exited", data: base64([3, 0, 0, 0, 2, 0, 255]) })
  assert.deepEqual(s.closed, s.urls)
})

test("a failed stream drops buffered output and cannot reconnect through a poll", async (t) => {
  const s = await fixture(t)
  const key = await s.ready()
  s.sockets[0].frame(binary(1, "private"))
  s.sockets[0].dispatchEvent(new Event("error"))

  const next = poll(key, 2)
  const late = poll(key, 3, { input: base64("late") })
  failure(await s.send(next), next, "failed")
  failure(await s.send(late), late)
  assert.deepEqual(inputs(s.frames), [])
  assert.equal(s.urls.length, 1)
  assert.deepEqual(s.closed, s.urls)
  assert.deepEqual(s.calls(), [attach])
})

test("hidden size changes wait for focus and control bytes reach the same shell exactly", async (t) => {
  const s = await fixture(t)
  const key = await s.ready()
  const size = { cols: 110, rows: 42 }
  await s.ready(poll(key, 2, { ...size, focused: false }))
  assert.deepEqual(frameTypes(s.frames), ["resize", "focus", "hide"])

  const data = "\u001b[A\u0003\0\t🌿\r"
  await s.ready(poll(key, 3, { ...size, input: base64(data) }))
  await s.ready(poll(key, 4, { cols: 120, rows: 36 }))
  const { clientId } = s.frames[0]
  assert.match(clientId, /\S/)
  assert.deepEqual(s.frames, [
    { type: "resize", cols: 80, rows: 24, clientId, clientSeq: 1 },
    { type: "focus", clientId, clientSeq: 2 },
    { type: "hide", clientId, clientSeq: 3 },
    { type: "resize", ...size, clientId, clientSeq: 4 },
    { type: "focus", clientId, clientSeq: 5 },
    { type: "input", data, clientId, clientSeq: 6 },
    { type: "resize", cols: 120, rows: 36, clientId, clientSeq: 7 }
  ])
  assert.deepEqual(s.calls(), [attach])
})

test("close retires a visit and stale keys cannot drain, write or close its replacement", async (t) => {
  const s = await fixture(t)
  const old = await s.ready()
  const close = { ...initial, action: "close", key: old, serial: 2 }
  success(await s.send(close), close, { status: "closed" })
  assert.deepEqual(s.closed, s.urls)
  const late = poll(old, 3, { input: base64("late") })
  failure(await s.send(late), late)
  const repeated = { ...initial, serial: 3 }
  failure(await s.send(repeated), repeated)

  const key = await s.ready({ ...initial, visit: 2, serial: 3 })
  assert.notEqual(key, old)
  s.sockets[0].frame(binary(1, "old"))
  s.sockets[1].frame(binary(1, "x"))
  const next = poll(key, 4, { visit: 2 })
  const input = base64("stale")
  for (const attempt of [
    { ...initial, serial: 4 },
    { ...next, key: old, input },
    { ...next, key: old, action: "close" },
    { ...next, key: "", input },
    { ...next, key: "", action: "close" },
    { ...next, visit: 1, input },
    { ...next, tab: "terminal:other", input }
  ])
    failure(await s.send(attempt), attempt)
  success(await s.send(next), next, { data: base64([1, 0, 0, 0, 1, 120]) })
  assert.equal(s.closed.length, 1)
  assert.equal(s.urls.length, 2)
  assert.deepEqual(s.calls(), [attach, attach])
  assert.deepEqual(inputs(s.frames), [])
})

test("duplicate serials during and after delivery cannot repeat a keystroke", async (t) => {
  const s = await fixture(t)
  const key = await s.ready()
  const press = poll(key, 2, { input: base64("\u0003") })
  const [sent, concurrent] = await Promise.all([s.send(press), s.send(press)])
  success(sent, press)
  failure(concurrent, press)
  failure(await s.send(press), press)
  await s.ready(poll(key, 3))
  failure(await s.send(press), press)
  assert.deepEqual(inputs(s.frames), ["\u0003"])
})

test("only an exact open for a scoped terminal can attach", async (t) => {
  const s = await fixture(t)
  for (const change of [
    { action: "start" },
    { tab: "terminal:shell-session" },
    { visit: 0 },
    { serial: 0 },
    { key: "unknown" },
    { input: base64("open") },
    { input: undefined },
    { cols: 0 },
    { rows: 1.5 },
    { focused: 1 },
    { cwd: "/other" }
  ]) {
    const attempt = { ...initial, ...change }
    failure(await s.send(attempt), attempt)
  }
  assert.deepEqual(s.calls(), [])
  assert.deepEqual(s.urls, [])
  await s.ready()
})

test("a focused poll requires canonical base64 of at most 32768 UTF-8 bytes", async (t) => {
  const s = await fixture(t)
  const key = await s.ready()
  const limit = "é".repeat(16384)
  const valid = poll(key, 2, { input: base64(limit) })
  for (const change of [
    { input: "Aw" },
    { input: "Ax==" },
    { input: "Aw==\n" },
    { input: base64([195, 40]) },
    { input: base64(limit + "x") },
    { focused: false },
    { action: "close" }
  ]) {
    const attempt = { ...valid, ...change }
    failure(await s.send(attempt), attempt)
  }
  assert.deepEqual(frameTypes(s.frames), ["resize", "focus"])
  const [accepted] = await exchange(s.client, valid)
  success(accepted, valid)
  assert.deepEqual(inputs(s.frames), [limit])
})

test("a pane reassigned after navigation cannot attach to either session", async (t) => {
  const s = await fixture(t)
  s.tab.resourceId = "replacement"
  failure(await s.send(initial), initial, "changed")
  assert.deepEqual(s.calls(), [])
  assert.deepEqual(s.urls, [])
})

test("a pane reassigned during the handshake discards replay before taking focus", async (t) => {
  const s = await fixture(t, {
    before(socket, { tab }) {
      socket.frame(binary(1, "private"))
      tab.resourceId = "replacement"
    }
  })
  s.runtime.nextOutputSeq = 2
  failure(await s.send(initial), initial, "changed")
  assert.deepEqual(s.calls(), [attach])
  assert.equal(s.urls.length, 1)
  assert.deepEqual(s.closed, s.urls)
  assert.deepEqual(s.frames, [])
})

for (const [operation, changes] of Object.entries({
  output: {},
  input: { input: base64("private") },
  resize: { cols: 120 }
})) {
  test("a replaced checkout blocks live terminal " + operation, async (t) => {
    const s = await fixture(t)
    const key = await s.ready()
    s.sockets[0].frame(binary(1, "private"))
    s.navigation.checkouts[0].createdAt = "replacement"
    const next = poll(key, 2, changes)
    failure(await s.send(next), next, "changed")
    assert.deepEqual(frameTypes(s.frames), ["resize", "focus"])
    assert.deepEqual(s.closed, s.urls)
    assert.deepEqual(s.calls(), [attach])
  })
}

test("browsing rejects live requests through the reader without terminal writes or sockets", async (t) => {
  const s = await fixture(t, { mode: "read-only" })
  const input = poll("forged", 2, { input: base64("private") })
  const close = { ...initial, action: "close", key: "forged", serial: 3 }
  const messages = [initial, input, close]
  const replies = await exchange(s.client, ...messages)
  for (const [index, reply] of replies.entries()) failure(reply, messages[index])
  assert.deepEqual(s.calls(), [])
  assert.deepEqual(s.urls, [])
})

test("a disconnect before the input receipt never retries on the old or a fresh visit", async (t) => {
  const s = await fixture(t, {
    onInput(socket) {
      socket.dispatchEvent(new Event("close"))
    }
  })
  const key = await s.ready()
  const press = poll(key, 2, { input: base64("\r") })
  failure(await s.send(press), press, "unconfirmed")
  assert.deepEqual(inputs(s.frames), ["\r"])
  failure(await s.send(press), press)
  const retry = { ...press, serial: 3 }
  failure(await s.send(retry), retry)
  assert.deepEqual(s.closed, s.urls)
  await s.ready({ ...initial, visit: 2, serial: 4 })
  assert.deepEqual(inputs(s.frames), ["\r"])
  assert.equal(s.urls.length, 2)
  assert.deepEqual(s.calls(), [attach, attach])
})

test("client abort closes the socket and settles dispatched input despite a late receipt", async (t) => {
  const sent = Promise.withResolvers()
  const s = await fixture(t, { onInput: sent.resolve })
  const key = await s.ready()
  const press = poll(key, 2, { input: base64("x") })
  const pending = s.send(press)
  const socket = await Promise.race([sent.promise, pending])
  assert.equal(socket, s.sockets[0])

  await s.client.close()
  assert.deepEqual(s.closed, s.urls)
  socket.frame({ type: "ack", seq: 0, clientSeq: s.frames.at(-1).clientSeq })
  failure(await pending, press, "unconfirmed")
  const reopen = { ...initial, visit: 2, serial: 3 }
  failure(await s.send(reopen), reopen)
  assert.deepEqual(inputs(s.frames), ["x"])
  assert.equal(s.urls.length, 1)
  assert.deepEqual(s.calls(), [attach])
})

test("terminal-generated replies do not claim PTY size from another session", async (t) => {
  const s = await fixture(t)
  const key = await s.ready()
  const response = "\u001b[12;34R"
  const message = poll(key, 2, { action: "reply", input: base64(response) })
  const hidden = { ...message, focused: false }
  failure(await s.send(hidden), hidden)
  await s.ready(message)
  assert.deepEqual(s.frames.at(-1), {
    type: "input",
    data: response,
    claim: false,
    clientId: s.frames[0].clientId,
    clientSeq: 3
  })
  await s.ready(poll(key, 3, { input: base64("x") }))
  assert.equal(Object.hasOwn(s.frames.at(-1), "claim"), false)
})

test("a large bracketed paste preserves every Unicode boundary and the final closing marker", async (t) => {
  const s = await fixture(t)
  const key = await s.ready()
  const data = "\u001b[200~" + "z".repeat(32761) + "🌿".repeat(57000) + "\u001b[201~"
  const paste = poll(key, 2, { action: "batch", input: base64(data) })
  for (const text of ["", "short", "x".repeat(262157)]) {
    const invalid = { ...paste, input: base64(text) }
    failure(await s.send(invalid), invalid)
  }
  await s.ready(paste)
  const user = inputs(s.frames)
  assert.equal(user.join(""), data)
  assert.ok(user.length > 1 && user.every((chunk) => Buffer.byteLength(chunk) <= 32768))
  failure(await s.send(paste), paste)
  assert.equal(inputs(s.frames).join(""), data)
})

test("a batch interruption stops delivery with no automatic repeat", async (t) => {
  let count = 0
  const s = await fixture(t, {
    onInput(socket, frame) {
      if (++count === 2) socket.close()
      else socket.frame({ type: "ack", seq: 0, clientSeq: frame.clientSeq })
    }
  })
  const key = await s.ready()
  const paste = poll(key, 2, { action: "batch", input: base64("x".repeat(110000)) })
  failure(await s.send(paste), paste, "unconfirmed")
  assert.equal(count, 2)
  failure(await s.send(paste), paste)
  assert.equal(count, 2)
})
