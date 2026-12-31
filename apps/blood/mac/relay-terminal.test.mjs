import assert from "node:assert/strict"
import { once } from "node:events"
import { createRequire } from "node:module"
import test from "node:test"
import { setImmediate } from "node:timers/promises"

import { terminalStream } from "../terminal-stream.mjs"
import { relayLibraries, relayPair } from "./relay-fixture.mjs"

const lib = await relayLibraries()
const path = "/v1/terminals/pty_1-A/socket?protocol=2&lastOutputSeq=0"
const setup = JSON.stringify({ type: "ready", seq: 0, protocol: 2 })
const size = JSON.stringify({ type: "size", seq: 0, cols: 95, rows: 32 })

function stream(pair, peer, verify = async () => {}) {
  return terminalStream(
    { signal: pair.controller.signal, terminal: peer.terminal },
    { terminalId: "pty_1-A", nextOutputSeq: 2 },
    verify
  )
}

function output(seq, text) {
  const header = Buffer.alloc(9)
  header[0] = 1
  header.writeBigUInt64BE(BigInt(seq), 1)
  return Buffer.concat([header, Buffer.from(text)])
}

test("a remote terminal uses the real proxy and delivers a multipart replay, live output and acknowledged input", async (t) => {
  const { WebSocketServer } = createRequire(
    new URL("../../../packages/machine-routes/package.json", import.meta.url)
  )("ws")
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
  t.after(() => {
    for (const socket of server.clients) socket.terminate()
    server.close()
  })
  await once(server, "listening")
  const received = []
  const frames = []
  const big = "🌊".repeat(72000)
  const arrived = Promise.withResolvers()
  server.on("connection", (socket, request) => {
    received.push(request.url)
    socket.on("message", (data) => {
      const frame = JSON.parse(data.toString())
      frames.push(frame)
      socket.send(JSON.stringify({ type: "ack", seq: 0, clientSeq: frame.clientSeq }))
      if (frame.type === "input") arrived.resolve()
    })
    socket.send(setup)
    socket.send(size)
    socket.send(output(1, big))
    socket.send(output(2, "ready"))
  })
  const pair = relayPair(lib, {
    terminal: lib.wsChannelHandler("http://127.0.0.1:" + server.address().port)
  })
  const peer = await pair.open()
  t.after(peer.close)
  let checks = 0
  const client = stream(pair, peer, async () => {
    checks++
  })
  t.after(client.close)
  await client.connect()
  assert.equal(await client.send(Buffer.from("你好\r")), "sent")
  await arrived.promise
  assert.deepEqual(received, [path])
  assert.deepEqual(
    frames.map((x) => [x.type, x.data]),
    [["input", "你好\r"]]
  )
  assert.ok(checks >= 2)
  const batch = client.drain(400000)
  assert.equal(batch.status, "ready")
  assert.equal(batch.more, false)
  assert.deepEqual(
    batch.frames.map((x) => x.kind),
    ["replay", "output"]
  )
  assert.equal(batch.frames[0].data.toString(), big)
  assert.equal(batch.frames[1].data.toString(), "ready")
  assert.deepEqual(pair.errors, [])
  assert.deepEqual(pair.requests, [])
})

test("only the terminal stream endpoint is available through the WebSocket adapter", async (t) => {
  const pair = relayPair(lib)
  const peer = await pair.open()
  t.after(peer.close)
  for (const name of [
    path + "&extra=1",
    path.replace("pty_1-A", "a/b"),
    path.replace("pty_1-A", "%2e"),
    "ws://127.0.0.1" + path,
    "/v1/other",
    path.replace("protocol=2", "protocol=1"),
    "",
    null
  ])
    assert.throws(() => peer.terminal(name))
  assert.throws(() =>
    terminalStream(
      { port: 8080, terminal: peer.terminal, signal: pair.controller.signal },
      { terminalId: "a" },
      async () => {}
    )
  )
  assert.equal(pair.sockets.length, 1)
  assert.deepEqual(pair.errors, [])
})

async function mock(t) {
  const sessions = []
  const pair = relayPair(lib, {
    terminal(channel) {
      const writes = []
      sessions.push({ channel, writes })
      channel.onData = (frame) => writes.push(JSON.parse(frame.data))
      channel.send({ kind: "text", data: setup })
      channel.send({ kind: "text", data: size })
    }
  })
  const peer = await pair.open()
  t.after(peer.close)
  const start = async () => {
    const client = stream(pair, peer)
    t.after(client.close)
    await client.connect()
    return { client, ...sessions.at(-1) }
  }
  return { pair, peer, start }
}

test("a broken remote stream rejects late acknowledgements and never resends pending input", async (t) => {
  const f = await mock(t)
  const { client, writes, channel } = await f.start()
  const input = client.send(Buffer.from("echo preview\r"))
  await setImmediate()
  assert.equal(writes.length, 1)
  channel.close("done")
  assert.equal(await input, "unconfirmed")
  assert.equal(await client.send(Buffer.of(10)), "changed")
  assert.equal(writes.length, 1)
  assert.ok(f.peer.active())
})

test("a partial or invalid frame closes only its own terminal channel", async (t) => {
  const f = await mock(t)
  const working = await f.start()
  for (const bad of [
    [
      { kind: "part", data: "AQ" },
      { kind: "text", data: size }
    ],
    [{ kind: "binary-end", data: "AAAA" }],
    [{ kind: "part", data: "*" }],
    [{ kind: "binary", data: "!" }],
    [{ kind: "text-end", data: "AAAA" }],
    [{ kind: "unknown", data: "x" }],
    [
      { kind: "part", data: "AA" },
      { kind: "binary", data: "AQ" }
    ]
  ]) {
    const { client, channel } = await f.start()
    for (const frame of bad) channel.send(frame)
    await setImmediate()
    assert.equal(client.drain().status, "failed")
  }
  working.channel.send(lib.encodeWsFrames(output(2, "ok"))[0])
  await setImmediate()
  const read = working.client.drain()
  assert.equal(read.status, "ready")
  assert.equal(read.frames[0].data.toString(), "ok")
  f.peer.close()
  assert.equal(working.client.drain().status, "closed")
})

test("loss of room ownership during a write prevents delivery", async (t) => {
  const pair = relayPair(lib, {
    terminal(channel) {
      channel.send({ kind: "text", data: setup })
      channel.send({ kind: "text", data: size })
      channel.onData = () => assert.fail("A stale stream tried to write")
    }
  })
  const peer = await pair.open()
  t.after(peer.close)
  let current = true
  const client = stream(pair, peer, async () => {
    if (!current) throw new Error("Changed room")
  })
  t.after(client.close)
  await client.connect()
  current = false
  assert.equal(await client.send(Buffer.of(13)), "changed")
  assert.equal(client.drain().status, "failed")
})
