import { hash } from "node:crypto"
import { EventEmitter } from "node:events"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "esbuild"

export async function relayLibraries() {
  const folder = mkdtempSync(join(tmpdir(), "blood-relay-"))
  try {
    const dir = import.meta.dirname
    const outfile = join(folder, "lib.mjs")
    await build({
      stdin: {
        contents: [
          'export { machineRelay } from "./cloud-relay.mjs"',
          'export { generateDeviceKeyPair } from "../../../packages/cloud-crypto/src/index.ts"',
          'export { ChannelReceiver } from "../../../packages/cloud-client/src/channel-receiver.ts"',
          'export { httpChannelHandler, wsChannelHandler } from "../../../packages/cloud-client/src/node-proxy.ts"',
          'export { chunkFrames,headFrame,encodeWsFrames,parseWsFrame } from "../../../packages/cloud-client/src/cloud-proxy.ts"',
          'export * from "../../../packages/api/src/cloud-protocol.ts"'
        ].join("\n"),
        resolveDir: dir
      },
      alias: {
        "@codevisor/api": join(dir, "relay-api.mjs"),
        ws: realpathSync(
          resolve(dir, "../../../packages/machine-routes/node_modules/ws/wrapper.mjs")
        )
      },
      conditions: ["@codevisor/source"],
      platform: "node",
      format: "esm",
      target: "node24",
      define: {
        "process.env.WS_NO_BUFFER_UTIL": "true",
        "process.env.WS_NO_UTF_8_VALIDATE": "true"
      },
      banner: { js: "const require = process.getBuiltinModule;" },
      bundle: true,
      outfile
    })
    return await import(pathToFileURL(outfile).href)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

export function relayPair(lib, options = {}) {
  const keys = lib.generateDeviceKeyPair()
  const peer = {
    deviceId: "machine-id",
    name: "Office",
    serverId: "server-office",
    publicKey: keys.publicKey,
    online: true,
    lastSeenAt: new Date().toISOString(),
    ...options.peer
  }
  const fingerprint = hash("sha256", Buffer.from(keys.publicKey, "base64url"))
  const target = Object.freeze({
    ...peer,
    id: peer.serverId,
    userId: "account-id",
    fingerprint,
    saved: fingerprint
  })
  const server = {
    kind: "local",
    id: peer.serverId,
    name: "Office",
    cloudDeviceId: peer.deviceId,
    machineId: "database",
    version: "1.2.3",
    platform: "darwin"
  }
  const controller = new AbortController()
  const calls = []
  const requests = []
  const app = []
  const sockets = []
  const errors = []
  const hello = []
  const machineReplies = []

  const cloud = async (op, fields) => {
    calls.push({ op, fields })
    return {
      userId: target.userId,
      ticket: "sample-ticket",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      ...options.issued
    }
  }

  function transmit(channel, body = server, status = 200) {
    channel.send(lib.headFrame(status, [["Content-Type", "application/json; charset=utf-8"]]))
    if (status !== 204)
      for (const frame of lib.chunkFrames(Buffer.from(JSON.stringify(body)))) channel.send(frame)
    channel.send({ kind: "end" })
    channel.close("done")
  }

  function create(url, config) {
    const socket = new EventEmitter()
    Object.assign(socket, { url, config, closed: 0 })
    sockets.push(socket)
    const deliver = (bytes, binary) =>
      queueMicrotask(() => {
        if (!socket.closed) socket.emit("message", bytes, binary)
      })
    socket.frame = (message) => deliver(Buffer.from(JSON.stringify(message)), false)
    const machine = new lib.ChannelReceiver({
      secretKey: keys.secretKey,
      channelHandlers: {
        ws(channel) {
          if (options.terminal) options.terminal(channel)
          else channel.close("rejected")
        },
        http(channel) {
          requests.push(channel.params)
          if (options.proxy) {
            lib.httpChannelHandler("http://127.0.0.1:55555", (error) => errors.push(error))(channel)
            return
          }
          const chunks = []
          channel.onData = (value) => {
            if (value.kind === "chunk") chunks.push(Buffer.from(value.data, "base64url"))
            if (value.kind !== "end") return
            if (options.handle)
              options.handle({ channel, socket, transmit, server, body: Buffer.concat(chunks) })
            else transmit(channel)
          }
        }
      },
      sendEnvelope(_, frame, payload = new Uint8Array(0)) {
        const bytes = lib.encodeRelayEnvelopes([
          { header: { machineId: peer.deviceId, frame }, payload }
        ])
        machineReplies.push(bytes)
        deliver(bytes, true)
      },
      ready: () => true
    })
    socket.send = (bytes) => {
      if (typeof bytes === "string") {
        const frame = JSON.parse(bytes)
        if (frame.t === "ping") {
          socket.frame({ t: "pong" })
          return
        }
        hello.push(frame)
        socket.device = frame.device
        if (!options.silent)
          socket.frame({
            t: "welcome",
            protocol: lib.CLOUD_PROTOCOL_VERSION,
            connectionId: "connection",
            machines: [peer],
            ...options.welcome
          })
        return
      }
      app.push(bytes)
      for (const message of lib.decodeRelayEnvelopes(bytes)) {
        const header = lib.parseAppRelayHeader(message.header)
        if (header?.machineId !== peer.deviceId) throw new Error("wrong destination")
        const { deviceId, publicKey } = socket.device
        machine.handleRelay("app", header.frame, message.payload, publicKey, deviceId, "app")
      }
    }
    socket.terminate = () => {
      socket.closed++
      socket.emit("close")
    }
    queueMicrotask(() => socket.emit("open"))
    return socket
  }

  const connect = lib.machineRelay(create, options.timeout ?? 2000)
  const open = (extra) => connect({ target, cloud, signal: controller.signal, ...extra })
  return {
    peer,
    target,
    server,
    controller,
    open,
    connect,
    calls,
    sockets,
    requests,
    errors,
    hello,
    app,
    machineReplies
  }
}
