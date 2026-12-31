import assert from "node:assert/strict"

import { setup } from "./terminal-fixture.mjs"
import { captureSocket } from "./terminal-socket-fixture.mjs"

const route = "@terminal-live"
export const attach = "POST /v1/terminals"
export const initial = {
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

export function poll(key, serial, changes = {}) {
  return { ...initial, action: "poll", key, serial, ...changes }
}

export function line(message) {
  return route + ":" + JSON.stringify(message)
}

export function base64(bytes) {
  return Buffer.from(bytes).toString("base64")
}

export function binary(seq, bytes, type = 1) {
  const payload = Buffer.from(bytes)
  const frame = new ArrayBuffer(9 + payload.length)
  const header = new DataView(frame)
  header.setUint8(0, type)
  header.setBigUint64(1, BigInt(seq))
  new Uint8Array(frame, 9).set(payload)
  return frame
}

export function frameTypes(frames) {
  return frames.map((frame) => frame.type)
}

export function inputs(frames) {
  return frames.filter((frame) => frame.type === "input").map((frame) => frame.data)
}

export function success(reply, request, { status = "ready", data = "", more = false } = {}) {
  const { serial, visit } = request
  const key = ["open", "launch"].includes(request.action) ? reply.console?.key : request.key
  assert.match(key, /\S/)
  assert.deepEqual(reply, { route, ok: true, console: { serial, visit, key, status, more, data } })
  return key
}

export function failure(reply, request, status) {
  if (!status) {
    assert.deepEqual(reply, { route, ok: false })
    return
  }
  const { serial, visit, key } = request
  assert.deepEqual(reply, {
    route,
    ok: false,
    console: { serial, visit, key, status, more: false, data: "" }
  })
}

export async function fixture(t, { before, onInput, onTerminate, ...options } = {}) {
  return trackedSockets(t, await setup(t, options), before, onInput, onTerminate)
}

export function trackedSockets(t, server, before, onInput, onTerminate) {
  const sockets = []
  const frames = []
  const capture = captureSocket(t, {
    before(socket) {
      socket.frames = []
      sockets.push(socket)
      before?.(socket, server)
    },
    sent(socket) {
      const frame = capture.frames.at(-1)
      if (frame.type === "ping") return socket.frame({ type: "pong", seq: 0, t: frame.t })
      socket.frames.push(frame)
      frames.push(frame)
      if (frame.type === "close" && onTerminate) return onTerminate(socket, frame)
      if (frame.type === "input" && onInput) return onInput(socket, frame)
      return socket.frame({ type: "ack", seq: 0, clientSeq: frame.clientSeq })
    }
  })
  const send = (message) => server.client.open(line(message))
  async function ready(message = initial, expected) {
    return success(await send(message), message, expected)
  }
  return { ...server, send, ready, sockets, frames, urls: capture.urls, closed: capture.closed }
}
