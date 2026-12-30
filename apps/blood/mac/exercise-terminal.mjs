import assert from "node:assert/strict"
import { createHash } from "node:crypto"

import { createdAt } from "../delivery-fixture.mjs"

const route = "@terminal-live"
const path = "/v1/terminals/runtime/socket"
const output = Buffer.from("\u001b[1;32mWorkspace terminal\u001b[0m\r\n")
const guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

function frame(data) {
  const text = !Buffer.isBuffer(data)
  const bytes = text ? Buffer.from(JSON.stringify(data)) : data
  assert.ok(bytes.length < 126)
  return Buffer.concat([Buffer.from([text ? 129 : 130, bytes.length]), bytes])
}

function respond(request, socket) {
  const key = request.headers["sec-websocket-key"]
  if (request.url !== path + "?protocol=2&lastOutputSeq=0" || typeof key !== "string")
    return socket.destroy()
  const accept = createHash("sha1")
    .update(key + guid)
    .digest("base64")
  const headers = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Accept: " + accept,
    "",
    ""
  ].join("\r\n")
  const prefix = Buffer.alloc(9)
  prefix[0] = 1
  prefix.writeBigUInt64BE(1n, 1)
  socket.on("error", () => socket.destroy())
  socket.on("end", () => socket.destroy())
  socket.once("data", (data) => {
    if (data[0] === 136) socket.end(Buffer.from([136, 0]))
    else socket.destroy()
  })
  return socket.write(
    Buffer.concat([
      Buffer.from(headers),
      frame({ type: "ready", protocol: 2, seq: 0 }),
      frame({ type: "size", cols: 80, rows: 24, seq: 0 }),
      frame(Buffer.concat([prefix, output])),
      frame({ type: "exit", seq: 2, exitCode: 0 })
    ])
  )
}

export function terminalProbe({ root, pages, listener }, routes, after) {
  const sockets = new Set()
  const attachments = []
  listener.on("upgrade", (request, socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    respond(request, socket)
  })
  after.push(() => {
    for (const socket of sockets) socket.destroy()
  })
  pages.get("/v1/navigation").panes.push({
    id: "shell",
    paneType: "terminal",
    workspaceId: "workspace",
    providerId: "codevisor",
    resourceKind: "terminal",
    resourceId: "shell-session",
    title: "Terminal",
    position: "z",
    createdAt
  })
  routes["POST /v1/terminals"] = (body) => {
    attachments.push(body)
    return { status: 201, body: { terminalId: "runtime", websocketPath: path, nextOutputSeq: 2 } }
  }
  return async (request, mode) => {
    const message = {
      action: "open",
      tab: "terminal:shell",
      visit: 1,
      serial: 1,
      key: "",
      cols: 80,
      rows: 24,
      focused: false,
      input: ""
    }
    const reply = await request(route, message)
    if (mode === "read-only") {
      assert.deepEqual(reply, { route, ok: false })
      assert.deepEqual(attachments, [])
      return
    }
    assert.deepEqual(attachments, [
      { sessionId: "shell-session", cwd: root, cols: 80, rows: 24, attachOnly: true }
    ])
    assert.equal(reply.route, route)
    assert.equal(reply.ok, true)
    const result = reply.console
    assert.equal(result.status, "exited")
    const bytes = Buffer.from(result.data, "base64")
    assert.equal(bytes[0], 3)
    assert.equal(bytes.readUInt32BE(1), output.length)
    assert.deepEqual(bytes.subarray(5), output)
  }
}
