import assert from "node:assert/strict"
import { test } from "node:test"

import { terminalStream } from "./terminal-stream.mjs"

const ready = { type: "ready", seq: 0, protocol: 2 }
const size = { type: "size", seq: 0, cols: 80, rows: 24 }
const runtime = { terminalId: "pty_1-A" }
const key = Buffer.from("\r")

class Socket extends EventTarget {
  readyState = 1
  bufferedAmount = 0
  sent = []
  closes = 0
  writes = new EventTarget()

  frame(message) {
    let data = message
    if (typeof message !== "string" && !(message instanceof ArrayBuffer))
      data = JSON.stringify(message)
    this.dispatchEvent(new MessageEvent("message", { data }))
  }

  handshake() {
    this.frame(ready)
    this.frame(size)
  }

  ack(clientSeq) {
    this.frame({ type: "ack", seq: 0, clientSeq })
  }

  send(text) {
    this.sent.push(JSON.parse(text))
    this.writes.dispatchEvent(new Event(String(this.sent.length)))
  }

  async write(number) {
    if (this.sent.length < number)
      await new Promise((resolve) =>
        this.writes.addEventListener(String(number), resolve, { once: true })
      )
    return this.sent[number - 1]
  }

  close() {
    this.closes++
    this.readyState = 3
    this.dispatchEvent(new Event("close"))
  }
}

function binary(seq, data = "", type = 1) {
  const body = Buffer.from(data)
  const bytes = new ArrayBuffer(9 + body.length)
  const view = new DataView(bytes)
  view.setUint8(0, type)
  view.setBigUint64(1, BigInt(seq))
  new Uint8Array(bytes, 9).set(body)
  return bytes
}

function setup(t, target = runtime) {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const controller = new AbortController()
  const context = { port: 4567, signal: controller.signal }
  const verify = t.mock.fn(async () => {})
  const socket = new Socket()
  const constructor = t.mock.method(globalThis, "WebSocket", function (url) {
    socket.url = url
    return socket
  })
  const stream = terminalStream(context, target, verify)
  t.after(stream.close)
  return { stream, socket, verify, controller, constructor, context }
}

async function connected(t, target) {
  const fixture = setup(t, target)
  const opened = fixture.stream.connect()
  fixture.socket.handshake()
  await opened
  return fixture
}

test("validates the fixed loopback path and shares a single verified connection", async (t) => {
  const { stream, socket, verify, constructor, context } = setup(t)
  for (const port of [0, -1, 65536, 1.5, "80@elsewhere"])
    assert.throws(() => terminalStream({ ...context, port }, runtime, verify))
  for (const terminalId of ["", ".", "..", "a/b", "a?b", "%2e", "a#b", "x".repeat(129)])
    assert.throws(() => terminalStream(context, { terminalId }, verify))
  assert.equal(constructor.mock.callCount(), 0)
  const opened = stream.connect()
  const again = stream.connect()
  assert.equal(
    socket.url,
    "ws://127.0.0.1:4567/v1/terminals/pty_1-A/socket?protocol=2&lastOutputSeq=0"
  )
  assert.equal(socket.binaryType, "arraybuffer")
  socket.handshake()
  await Promise.all([opened, again])
  assert.equal(constructor.mock.callCount(), 1)
  assert.equal(verify.mock.callCount(), 1)
  stream.close()
  stream.close()
  await assert.rejects(stream.connect())
  assert.equal(socket.closes, 1)
  assert.deepEqual(socket.sent, [])
})

test("keeps replay private while verifying, then drains a coalesced sequence and a reset once", async (t) => {
  const { stream, socket, verify } = setup(t, { ...runtime, nextOutputSeq: 6 })
  const gate = Promise.withResolvers()
  verify.mock.mockImplementationOnce(() => gate.promise)
  const opened = stream.connect()
  socket.handshake()
  socket.frame(binary(5, "past"))
  socket.frame(binary(6, [0, 255]))
  socket.frame(binary(20, "screen", 2))
  assert.deepEqual(stream.drain(), { status: "connecting", frames: [], more: false })
  assert.equal(await stream.send(key), "changed")
  gate.resolve()
  await opened
  socket.frame(size)
  socket.frame(binary(23, "live"))
  assert.deepEqual(stream.drain(8), {
    status: "ready",
    frames: [
      { kind: "replay", data: Buffer.from("past") },
      { kind: "output", data: Buffer.from([0, 255]) },
      { kind: "reset", data: Buffer.from("sc") }
    ],
    more: true
  })
  socket.frame({ type: "exit", seq: 24, exitCode: 17 })
  assert.deepEqual(stream.drain(), {
    status: "exited",
    exitCode: 17,
    more: false,
    frames: [
      { kind: "replay", data: Buffer.from("reen") },
      { kind: "output", data: Buffer.from("live") }
    ]
  })
  assert.equal(await stream.send(key), "changed")
  assert.equal(socket.closes, 1)
})

test("accepts a reconstructed empty screen and exit sharing the head sequence during attach", async (t) => {
  const { stream, socket } = setup(t)
  const opened = stream.connect()
  socket.handshake()
  socket.frame(binary(33, "", 2))
  socket.frame({ type: "exit", seq: 33 })
  await opened
  assert.deepEqual(stream.drain(), {
    status: "exited",
    frames: [{ kind: "reset", data: Buffer.alloc(0) }],
    more: false
  })
})

test("rejects an owner change during the handshake and discards unverified output", async (t) => {
  const { stream, socket, verify } = setup(t)
  const gate = Promise.withResolvers()
  verify.mock.mockImplementationOnce(() => gate.promise)
  stream.focus(true)
  const opened = stream.connect()
  socket.handshake()
  socket.frame(binary(1, "private"))
  gate.reject(new Error("changed"))
  await assert.rejects(opened)
  assert.deepEqual(stream.drain(), { status: "failed", frames: [], more: false })
  assert.deepEqual(socket.sent, [])
})

test("rechecks the endpoint after asynchronous verification", async (t) => {
  const { stream, socket } = setup(t)
  const opened = stream.connect()
  socket.handshake()
  socket.url += "&redirected=true"
  await assert.rejects(opened)
  assert.equal(socket.closes, 1)
})

for (const [name, frames] of Object.entries({
  "missing ready": [size],
  "protocol downgrade": [{ ...ready, protocol: 1 }],
  "nonzero control sequence": [ready, { ...size, seq: 1 }],
  "bad size": [ready, { ...size, rows: 0 }],
  "early output": [ready, binary(1, "x")]
})) {
  test("rejects handshake with " + name, async (t) => {
    const { stream, socket, verify } = setup(t)
    const opened = stream.connect()
    for (const frame of frames) socket.frame(frame)
    await assert.rejects(opened)
    assert.equal(verify.mock.callCount(), 0)
    assert.equal(socket.closes, 1)
  })
}

test("serializes verification, snapshots interactive bytes, and matches acknowledgements exactly", async (t) => {
  const { stream, socket, verify } = await connected(t)
  const gate = Promise.withResolvers()
  verify.mock.mockImplementationOnce(() => gate.promise)
  const text = "\u001b[200~\0\r\n\u0003🦐\u001b[201~"
  const bytes = Buffer.from(text)
  const first = stream.send(bytes)
  bytes.fill(0)
  const second = stream.send(Buffer.alloc(32768, 65))
  assert.equal(verify.mock.callCount(), 2)
  assert.deepEqual(socket.sent, [])
  gate.resolve()
  const input = await socket.write(1)
  assert.ok(input.clientId)
  assert.deepEqual(input, { type: "input", data: text, clientSeq: 1, clientId: input.clientId })
  const paste = await socket.write(2)
  assert.equal(paste.data, "A".repeat(32768))
  assert.equal(paste.clientId, input.clientId)
  assert.equal(paste.clientSeq, 2)
  assert.equal(verify.mock.callCount(), 3)
  socket.ack(2)
  assert.equal(await second, "sent")
  socket.dispatchEvent(new Event("close"))
  assert.equal(await first, "unconfirmed")
  assert.equal(stream.drain().status, "closed")
})

test("rejects unsupported input without dispatching replacement characters", async (t) => {
  const { stream, socket, verify } = await connected(t)
  for (const data of [
    "a",
    new Uint8Array(1),
    Buffer.alloc(0),
    Buffer.alloc(32769),
    Buffer.from([255])
  ])
    assert.equal(await stream.send(data), "changed")
  assert.deepEqual(socket.sent, [])
  assert.equal(verify.mock.callCount(), 1)
})

test("shares sequence and client identity across resize, focus, hide and input", async (t) => {
  const { stream, socket } = setup(t)
  stream.resize(90, 30)
  stream.focus(true)
  const opened = stream.connect()
  socket.handshake()
  await opened
  stream.resize(-1, 10)
  stream.focus(false)
  stream.resize(110, 42)
  stream.focus(true)
  const sent = stream.send(key)
  const { clientId } = await socket.write(6)
  assert.deepEqual(socket.sent, [
    { type: "resize", cols: 90, rows: 30, clientId, clientSeq: 1 },
    { type: "focus", clientId, clientSeq: 2 },
    { type: "hide", clientId, clientSeq: 3 },
    { type: "resize", cols: 110, rows: 42, clientId, clientSeq: 4 },
    { type: "focus", clientId, clientSeq: 5 },
    { type: "input", data: "\r", clientId, clientSeq: 6 }
  ])
  for (const frame of socket.sent) socket.ack(frame.clientSeq)
  assert.equal(await sent, "sent")
  assert.equal(stream.drain().status, "ready")
})

test("fails closed when the owner changes between keystrokes", async (t) => {
  const { stream, socket, verify } = await connected(t)
  const first = stream.send(key)
  await socket.write(1)
  socket.ack(1)
  assert.equal(await first, "sent")
  verify.mock.mockImplementationOnce(async () => {
    throw new Error("changed")
  })
  assert.equal(await stream.send(key), "changed")
  assert.equal(socket.sent.length, 1)
  assert.equal(stream.drain().status, "failed")
})

test("an error followed by the server's finally ack cannot confirm input", async (t) => {
  const { stream, socket } = await connected(t)
  const sent = stream.send(key)
  await socket.write(1)
  socket.frame({ type: "error", seq: 0, message: "write failed" })
  socket.ack(1)
  assert.equal(await sent, "unconfirmed")
  assert.equal(stream.drain().status, "failed")
})

test("abort settles dispatched and verifying input separately and prevents late writes", async (t) => {
  const { stream, socket, controller, verify } = await connected(t)
  const first = stream.send(key)
  await socket.write(1)
  const gate = Promise.withResolvers()
  verify.mock.mockImplementationOnce(() => gate.promise)
  const second = stream.send(key)
  controller.abort()
  assert.deepEqual(await Promise.all([first, second]), ["unconfirmed", "changed"])
  gate.resolve()
  await gate.promise
  t.mock.timers.tick(30000)
  assert.equal(socket.sent.length, 1)
  assert.equal(socket.closes, 1)
  assert.equal(stream.drain().status, "closed")
})

test("an already aborted signal prevents socket creation", async (t) => {
  const { stream, controller, constructor } = setup(t)
  controller.abort()
  await assert.rejects(stream.connect())
  assert.equal(constructor.mock.callCount(), 0)
})

test("times out a stalled handshake verification", async (t) => {
  const { stream, socket, verify } = setup(t)
  const gate = Promise.withResolvers()
  verify.mock.mockImplementationOnce(() => gate.promise)
  const rejected = assert.rejects(stream.connect())
  socket.handshake()
  t.mock.timers.tick(6999)
  assert.equal(stream.drain().status, "connecting")
  t.mock.timers.tick(1)
  await rejected
  gate.resolve()
  assert.equal(stream.drain().status, "failed")
})

test("expires unacknowledged input without retries", async (t) => {
  const { stream, socket, constructor } = await connected(t)
  const result = stream.send(key)
  await socket.write(1)
  t.mock.timers.tick(6999)
  assert.equal(stream.drain().status, "ready")
  t.mock.timers.tick(1)
  assert.equal(await result, "unconfirmed")
  socket.ack(1)
  t.mock.timers.tick(30000)
  assert.equal(constructor.mock.callCount(), 1)
  assert.equal(socket.sent.filter((frame) => frame.type === "input").length, 1)
  assert.equal(stream.drain().status, "failed")
})

test("checks idle liveness and fails when a pong goes missing", async (t) => {
  const { stream, socket } = await connected(t)
  t.mock.timers.tick(5000)
  const [ping] = socket.sent
  assert.equal(ping.type, "ping")
  socket.frame({ type: "pong", seq: 0, t: ping.t })
  t.mock.timers.tick(5000)
  assert.equal(socket.sent.length, 2)
  t.mock.timers.tick(6999)
  assert.equal(stream.drain().status, "ready")
  t.mock.timers.tick(1)
  assert.equal(stream.drain().status, "failed")
})

for (const [name, frame] of Object.entries({
  "truncated header": new ArrayBuffer(8),
  "unknown binary type": binary(5, "", 3),
  "unsafe sequence": binary(2n ** 53n),
  duplicate: binary(4, "duplicate"),
  regression: binary(3, "stale", 2),
  "exit gap": { type: "exit", seq: 6 },
  "unexpected ack": { type: "ack", seq: 0, clientSeq: 1 },
  "oversize control": JSON.stringify(size) + " ".repeat(1024),
  "invalid control": "{"
})) {
  test("stops on " + name + " without exposing later bytes", async (t) => {
    const { stream, socket } = await connected(t)
    socket.frame(binary(4, "safe"))
    socket.frame(frame)
    socket.frame(binary(7, "later"))
    assert.deepEqual(stream.drain(), {
      frames: [{ kind: "output", data: Buffer.from("safe") }],
      status: "failed",
      more: false
    })
  })
}

test("enforces the byte limit across partial drains", async (t) => {
  const { stream, socket } = await connected(t)
  socket.frame(binary(1, Buffer.alloc(8 * 1024 * 1024)))
  const batch = stream.drain()
  assert.equal(batch.frames[0].data.length, 131072)
  assert.equal(batch.more, true)
  socket.frame(binary(2, Buffer.alloc(131072)))
  assert.equal(stream.drain(0).status, "ready")
  socket.frame(binary(3, "x"))
  assert.equal(stream.drain(0).status, "failed")
  assert.equal(socket.closes, 1)
})

test("bounds queued paste during stalled verification", async (t) => {
  const { stream, socket, verify } = await connected(t)
  const gate = Promise.withResolvers()
  verify.mock.mockImplementationOnce(() => gate.promise)
  const sends = Array.from({ length: 9 }, () => stream.send(Buffer.alloc(32768)))
  assert.deepEqual(await Promise.all(sends), Array(9).fill("changed"))
  gate.resolve()
  assert.deepEqual(socket.sent, [])
  assert.equal(stream.drain().status, "failed")
})

test("rechecks the destination before writing verified input", async (t) => {
  const { stream, socket, verify } = await connected(t, { ...runtime, nextOutputSeq: 0 })
  const gate = Promise.withResolvers()
  verify.mock.mockImplementationOnce(() => gate.promise)
  const input = stream.send(key)
  socket.url = "ws://127.0.0.1:4567/v1/terminals/other/socket?protocol=2&lastOutputSeq=0"
  gate.resolve()
  assert.equal(await input, "changed")
  assert.deepEqual(socket.sent, [])
  assert.equal(stream.drain().status, "failed")
})

test("keeps synchronous send failures uncertain and never resends", async (t) => {
  const { stream, socket } = await connected(t)
  const send = t.mock.method(socket, "send", () => {
    throw new Error("connection lost")
  })
  assert.equal(await stream.send(key), "unconfirmed")
  assert.equal(await stream.send(key), "changed")
  assert.equal(send.mock.callCount(), 1)
  assert.equal(socket.closes, 1)
})

test("detaching closes a pending handshake and discards late messages", async (t) => {
  const { stream, socket } = setup(t)
  const rejected = assert.rejects(stream.connect())
  stream.close()
  await rejected
  socket.handshake()
  socket.frame(binary(1, "late"))
  assert.deepEqual(stream.drain(), { frames: [], status: "closed", more: false })
})

test("a stalled input check expires before dispatch even on a responsive socket", async (t) => {
  const { stream, socket, verify } = await connected(t)
  const gate = Promise.withResolvers()
  verify.mock.mockImplementationOnce(() => gate.promise)
  const input = stream.send(key)
  t.mock.timers.tick(5000)
  socket.frame({ type: "pong", seq: 0, t: socket.sent[0].t })
  t.mock.timers.tick(1999)
  assert.equal(stream.drain().status, "ready")
  t.mock.timers.tick(1)
  assert.equal(await input, "changed")
  gate.resolve()
  await gate.promise
  assert.equal(socket.sent.length, 1)
  assert.equal(stream.drain().status, "failed")
})

test("bounds empty resets independently of the output byte budget", async (t) => {
  const { stream, socket } = await connected(t)
  for (let seq = 1; seq <= 8192; seq++) socket.frame(binary(seq, "", 2))
  assert.equal(stream.drain(0).status, "ready")
  socket.frame(binary(8193, "", 2))
  assert.equal(stream.drain(0).status, "failed")
})

test("acknowledged writes stay settled past their original deadlines", async (t) => {
  const { stream, socket } = await connected(t)
  stream.resize(80, 24)
  const input = stream.send(key)
  await socket.write(2)
  socket.ack(1)
  socket.ack(2)
  assert.equal(await input, "sent")
  t.mock.timers.tick(7000)
  assert.equal(stream.drain().status, "ready")
  stream.close()
  t.mock.timers.tick(30000)
  assert.equal(socket.sent.length, 3)
  assert.equal(socket.closes, 1)
})

test("socket errors interrupt outstanding input and retain failed status after close", async (t) => {
  const { stream, socket } = await connected(t)
  const input = stream.send(key)
  await socket.write(1)
  socket.dispatchEvent(new Event("error"))
  stream.close()
  assert.equal(await input, "unconfirmed")
  assert.equal(stream.drain().status, "failed")
  assert.equal(socket.closes, 1)
})
