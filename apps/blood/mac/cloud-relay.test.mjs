import assert from "node:assert/strict"
import { test } from "node:test"

import { relayLibraries, relayPair } from "./relay-fixture.mjs"

const lib = await relayLibraries()
const unavailable = /Couldn’t reach the verified machine\.$/

test("a personal connection uses the real relay channel and machine HTTP handler for a private, bounded info request", async (t) => {
  const f = relayPair(lib, { proxy: true })
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, { method, headers, body }) => {
    calls.push({ url, method, headers, body })
    return Response.json(f.server)
  })
  const peer = await f.open()
  t.after(peer.close)
  assert.deepEqual(f.calls, [{ op: "relayTicket", fields: { userId: f.target.userId } }])
  const [socket] = f.sockets
  assert.equal(socket.url, "wss://realtime.codevisor.dev/connect")
  assert.deepEqual(socket.config, {
    headers: { "x-codevisor-ticket": "sample-ticket" },
    agent: false,
    followRedirects: false,
    handshakeTimeout: 2000,
    maxPayload: lib.MAX_RELAY_MESSAGE_BYTES,
    perMessageDeflate: false
  })
  assert.equal(f.hello[0].t, "hello")
  assert.equal(f.hello[0].protocol, lib.CLOUD_PROTOCOL_VERSION)
  assert.equal(f.hello[0].device.kind, "app")
  assert.deepEqual(f.requests, [])
  assert.deepEqual(await peer.get("info"), f.server)
  assert.deepEqual(calls, [
    {
      url: "http://127.0.0.1:55555/v1/info",
      method: "GET",
      headers: { accept: "application/json" },
      body: undefined
    }
  ])
  assert.deepEqual(f.errors, [])
  for (const bytes of [...f.app, ...f.machineReplies, Buffer.from(JSON.stringify(f.hello))]) {
    assert.doesNotMatch(
      Buffer.from(bytes).toString(),
      /sample-ticket|account-id|database|Office|\/v1\/info/
    )
  }
  peer.close()
  peer.close()
  assert.equal(socket.closed, 1)
  await assert.rejects(peer.get("info"), unavailable)
})

test("concurrent reads match channel IDs and reassemble a multi-chunk JSON document with Unicode", async (t) => {
  let first
  const large = "🌱".repeat(150000)
  const f = relayPair(lib, {
    handle({ channel, transmit }) {
      if (!first) first = channel
      else {
        transmit(channel, { order: 2 })
        transmit(first, { order: 1, large })
      }
    }
  })
  const peer = await f.open()
  t.after(peer.close)
  const [one, two] = await Promise.all([peer.get("info"), peer.get("info")])
  assert.equal(one.order, 1)
  assert.equal(one.large, large)
  assert.equal(two.order, 2)
})

test("a connection refuses unapproved paths without transmitting them", async (t) => {
  const f = relayPair(lib)
  const peer = await f.open()
  t.after(peer.close)
  for (const path of [
    "/v1/info",
    "https://example.test/",
    "mcps",
    "info?machine=12",
    "../info",
    {},
    null
  ])
    await assert.rejects(peer.get(path), unavailable)
  assert.deepEqual(f.app, [])
  assert.deepEqual(await peer.get("info"), f.server)
})

test("missing trust, absent IDs and changed account receipts refuse to open a socket", async () => {
  const f = relayPair(lib)
  for (const invalid of [
    { online: false },
    { saved: undefined },
    { saved: "wrong" },
    { serverId: "" },
    { id: "other" },
    { userId: "" },
    { publicKey: lib.generateDeviceKeyPair().publicKey }
  ])
    await assert.rejects(f.open({ target: { ...f.target, ...invalid } }), unavailable)
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.sockets, [])
  for (const issued of [
    { userId: "other" },
    { ticket: "" },
    { ticket: "malformed\r\n" },
    { ticket: "a".repeat(8193) },
    { expiresAt: "bad" },
    { expiresAt: new Date(0).toISOString() },
    { expiresAt: new Date(Date.now() + 7200000).toISOString() }
  ]) {
    const fixture = relayPair(lib, { issued })
    await assert.rejects(fixture.open(), unavailable)
    assert.deepEqual(fixture.sockets, [])
  }
  await assert.rejects(
    f.open({
      cloud: () => {
        throw new Error("fixture personal secret")
      }
    }),
    unavailable
  )
})

test("the app device is retained within this reader only for the same account", async () => {
  const f = relayPair(lib)
  for (const userId of [f.target.userId, f.target.userId, "new-account"]) {
    const peer = await f.open({
      target: { ...f.target, userId },
      cloud: async () => ({
        userId,
        ticket: "valid",
        expiresAt: new Date(Date.now() + 60000).toISOString()
      })
    })
    peer.close()
  }
  const [a, b, c] = f.hello
  assert.deepEqual(a.device, b.device)
  assert.notEqual(a.device.publicKey, c.device.publicKey)
  assert.notEqual(a.device.deviceId, c.device.deviceId)
})

test("the welcome must identify exactly one trusted online device on the current protocol", async () => {
  const welcome = {}
  const f = relayPair(lib, { welcome })
  for (const patch of [
    { protocol: 0 },
    { t: "pong" },
    { machines: [] },
    { machines: [f.peer, f.peer] },
    { machines: [{ ...f.peer, serverId: "other" }] },
    { machines: [{ ...f.peer, deviceId: "other" }] },
    { machines: [{ ...f.peer, online: false }] },
    { machines: [{ ...f.peer, publicKey: lib.generateDeviceKeyPair().publicKey }] }
  ]) {
    Object.assign(welcome, patch)
    await assert.rejects(f.open(), unavailable)
    assert.equal(f.sockets.at(-1).closed, 1)
    for (const key of Object.keys(patch)) delete welcome[key]
  }
  assert.deepEqual(f.requests, [])
})

test("presence, reset, abort, timeout and interrupted delivery settle an in-flight read exactly once", async () => {
  for (const reason of [
    "reset",
    "offline",
    "replacement",
    "removed",
    "serverChange",
    "sessionChange",
    "error",
    "close",
    "abort",
    "timeout",
    "hubError",
    "duplicateWelcome"
  ]) {
    const f = relayPair(lib, {
      timeout: reason === "timeout" ? 60 : 2000,
      handle({ channel, socket }) {
        const machine = f.peer
        switch (reason) {
          case "reset":
            return socket.frame({ t: "machine-reset", machineId: machine.deviceId })
          case "offline":
            return socket.frame({ t: "presence", machine: { ...machine, online: false } })
          case "replacement":
            return socket.frame({
              t: "presence",
              machine: { ...machine, publicKey: lib.generateDeviceKeyPair().publicKey }
            })
          case "removed":
            return socket.frame({ t: "presence", machine, removed: true })
          case "serverChange":
            return socket.frame({ t: "presence", machine: { ...machine, serverId: "changed" } })
          case "sessionChange":
            return socket.frame({ t: "presence", machine: { ...machine, deviceId: "changed" } })
          case "error":
            return socket.emit("error", new Error("private-error"))
          case "close":
            return socket.emit("close")
          case "abort":
            return f.controller.abort()
          case "hubError":
            return socket.frame({
              t: "error",
              code: "machine-offline",
              message: "private",
              machineId: machine.deviceId,
              channelId: channel.channelId
            })
          case "duplicateWelcome":
            return socket.frame({
              t: "welcome",
              connectionId: "2",
              protocol: lib.CLOUD_PROTOCOL_VERSION,
              machines: [machine]
            })
          case "timeout":
            return undefined
          default:
            throw new Error(reason)
        }
      }
    })
    const connection = await f.open()
    await assert.rejects(connection.get("info"), unavailable, reason)
    assert.equal(f.requests.length, 1, reason)
    connection.close()
    assert.equal(f.sockets[0].closed, 1, reason)
  }
})

test("stale tickets and missing welcomes never reach a peer", async () => {
  const f = relayPair(lib, { silent: true, timeout: 50 })
  await assert.rejects(f.open(), unavailable)
  assert.equal(f.sockets[0].closed, 1)
  f.controller.abort()
  await assert.rejects(f.open(), unavailable)
  assert.equal(f.calls.length, 1)
  assert.equal(f.sockets.length, 1)
  const next = relayPair(lib)
  await assert.rejects(
    next.open({
      cloud: async () => {
        next.controller.abort()
        return {
          userId: next.target.userId,
          ticket: "valid",
          expiresAt: new Date(Date.now() + 60000).toISOString()
        }
      }
    }),
    unavailable
  )
  assert.equal(next.sockets.length, 0)
})

test("an early end, malformed headers, non-JSON data, redirection and invalid bodies fail closed", async () => {
  const head = lib.headFrame(200, [["content-type", "application/json"]])
  const end = { kind: "end" }
  const json = lib.chunkFrames(Buffer.from('{"ok":true}'))[0]
  for (const frames of [
    [end],
    [json, end],
    [head, end],
    [head, head, json, end],
    [{ ...head, status: 302 }, json, end],
    [{ ...head, headers: { "content-type": "text/html" } }, json, end],
    [head, { kind: "invalid" }, json, end],
    [head, { kind: "chunk", data: "" }, end],
    [head, ...lib.chunkFrames(Buffer.from([34, 255, 34])), end],
    [head, ...lib.chunkFrames(Buffer.from("{")), end],
    [head, json]
  ]) {
    const f = relayPair(lib, {
      handle({ channel }) {
        for (const frame of frames) channel.send(frame)
        channel.close("done")
      }
    })
    const peer = await f.open()
    await assert.rejects(peer.get("info"), unavailable)
    assert.equal(f.sockets[0].closed, 1)
  }
})
