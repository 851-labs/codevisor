import { randomUUID } from "node:crypto"

import Socket from "ws"

import {
  CLOUD_PROTOCOL_VERSION,
  MAX_RELAY_MESSAGE_BYTES,
  decodeHubToApp,
  decodeRelayEnvelopes,
  encodeCloudFrame,
  encodeRelayEnvelopes,
  parseHubToAppRelayHeader
} from "../../../packages/api/src/cloud-protocol.ts"
import { ChannelOpener } from "../../../packages/cloud-client/src/channel-opener.ts"
import {
  HTTP_CHANNEL_TYPE,
  parseHttpRequestFrame,
  appendBodyChunk,
  emptyBodyBuffer,
  concatBodyBuffer
} from "../../../packages/cloud-client/src/cloud-proxy.ts"
import { generateDeviceKeyPair } from "../../../packages/cloud-crypto/src/index.ts"
import { confirmedMachine } from "../machine-keys.mjs"

const endpoint = "wss://realtime.codevisor.dev/connect"
const protocol = CLOUD_PROTOCOL_VERSION
const utf8 = new TextDecoder("utf8", { fatal: true })
const unavailable = () => new Error("Couldn’t reach the verified machine.")

function requireValid(test) {
  if (!test) throw unavailable()
}

function peer(row, target) {
  requireValid(row?.deviceId === target.deviceId && row.serverId === target.serverId)
  requireValid(row.online && !row.ephemeral && row.publicKey === target.publicKey)
}

function verifyTicket(target, issued) {
  requireValid(issued?.userId === target.userId && typeof issued.ticket === "string")
  requireValid(/^[!-~]{1,8192}$/.test(issued.ticket) && typeof issued.expiresAt === "string")
  const left = Date.parse(issued.expiresAt) - Date.now()
  requireValid(left > 0 && left <= 65 * 60 * 1000)
}

function readJSON(opener, target, path, timeout) {
  return new Promise((resolve, reject) => {
    const channel = opener.open(target, HTTP_CHANNEL_TYPE, {
      method: "GET",
      path: "/v1/" + path,
      headers: { accept: "application/json" }
    })
    const body = emptyBodyBuffer()
    let started = false
    let done = false
    const timer = setTimeout(() => finish(), timeout)
    function finish(value) {
      if (done) return
      done = true
      clearTimeout(timer)
      channel.onData = null
      channel.onEnded = null
      try {
        channel.close()
      } catch {
        reject(unavailable())
        return
      }
      if (value === undefined) reject(unavailable())
      else resolve(value)
    }
    channel.onEnded = () => finish()
    channel.onData = (value) => {
      try {
        if (!started) {
          requireValid(value?.kind === "head" && value.status === 200)
          const mime = value.headers?.["content-type"]
          requireValid(typeof mime === "string" && /^application\/json(?:\s*;|$)/i.test(mime))
          started = true
          return
        }
        const frame = parseHttpRequestFrame(value)
        if (frame?.kind === "chunk") {
          requireValid(
            frame.data.length > 0 && body.totalBytes + frame.data.length <= 16 * 1024 * 1024
          )
          requireValid(appendBodyChunk(body, frame.data))
        } else {
          requireValid(frame?.kind === "end")
          finish(JSON.parse(utf8.decode(concatBodyBuffer(body))))
        }
      } catch {
        finish()
      }
    }
    try {
      channel.send({ kind: "end" })
    } catch {
      finish()
    }
  })
}

function connect(target, identity, socket, signal, timeout) {
  return new Promise((resolve, reject) => {
    let closed = false
    let ready = false
    let greeting = false
    let ping
    let waiting = false
    const timer = setTimeout(close, timeout)
    const opener = new ChannelOpener({
      secretKey: identity.keys.secretKey,
      peerKeyPins: {
        get(device) {
          requireValid(device === target.deviceId)
          return target.publicKey
        },
        set(device, key) {
          requireValid(device === target.deviceId && key === target.publicKey)
        }
      },
      sendEnvelope(machineId, frame, payload = new Uint8Array(0)) {
        requireValid(!closed && ready && machineId === target.deviceId)
        socket.send(encodeRelayEnvelopes([{ header: { machineId, frame }, payload }]))
      }
    })

    function close() {
      if (closed) return
      closed = true
      signal.removeEventListener("abort", close)
      clearTimeout(timer)
      clearInterval(ping)
      opener.dropAll()
      socket.terminate()
      if (!ready) reject(unavailable())
    }

    async function get(path) {
      requireValid(ready && !closed && path === "info")
      try {
        const value = await readJSON(opener, target, path, timeout)
        requireValid(!closed)
        return value
      } catch {
        close()
        throw unavailable()
      }
    }

    function heartbeat() {
      try {
        requireValid(!waiting)
        waiting = true
        socket.send(encodeCloudFrame({ t: "ping" }))
      } catch {
        close()
      }
    }

    function frameReceived(frame) {
      if (!ready) {
        requireValid(greeting && frame.t === "welcome" && frame.protocol === protocol)
        const matches = frame.machines.filter(
          (row) => row.deviceId === target.deviceId || row.serverId === target.serverId
        )
        requireValid(matches.length === 1)
        peer(matches[0], target)
        clearTimeout(timer)
        ready = true
        ping = setInterval(heartbeat, 25000)
        resolve({ get, close })
        return
      }
      switch (frame.t) {
        case "presence":
          if (
            frame.machine.deviceId === target.deviceId ||
            frame.machine.serverId === target.serverId
          ) {
            requireValid(!frame.removed)
            peer(frame.machine, target)
          }
          break
        case "machine-reset":
          if (frame.machineId === target.deviceId) close()
          break
        case "welcome":
          close()
          break
        case "error":
          if (frame.machineId === target.deviceId && frame.channelId)
            opener.handleHubError(frame.machineId, frame.channelId)
          else close()
          break
        case "pong":
          waiting = false
          break
      }
    }

    socket.on("error", close)
    socket.on("close", close)
    socket.on("open", () => {
      if (closed) return
      try {
        requireValid(!greeting)
        greeting = true
        socket.send(
          encodeCloudFrame({
            t: "hello",
            protocol,
            device: {
              kind: "app",
              name: "Codevisor Blood",
              deviceId: identity.id,
              publicKey: identity.keys.publicKey
            }
          })
        )
      } catch {
        close()
      }
    })
    socket.on("message", (bytes, binary) => {
      if (closed) return
      try {
        requireValid(bytes instanceof Uint8Array && bytes.length <= MAX_RELAY_MESSAGE_BYTES)
        if (!binary) {
          frameReceived(decodeHubToApp(utf8.decode(bytes)))
          return
        }
        requireValid(ready)
        for (const envelope of decodeRelayEnvelopes(bytes)) {
          const header = parseHubToAppRelayHeader(envelope.header)
          requireValid(header?.machineId === target.deviceId)
          opener.handleRelay(header.machineId, header.frame, envelope.payload)
        }
      } catch {
        close()
      }
    })
    if (signal.aborted) close()
    else signal.addEventListener("abort", close, { once: true })
  })
}

export function machineRelay(create = (url, options) => new Socket(url, options), timeout = 15000) {
  let identity
  return async ({ target, cloud, signal }) => {
    try {
      signal.throwIfAborted()
      confirmedMachine(target)
      const issued = await cloud("relayTicket", { userId: target.userId })
      signal.throwIfAborted()
      verifyTicket(target, issued)
      if (identity?.userId !== target.userId)
        identity = { userId: target.userId, id: randomUUID(), keys: generateDeviceKeyPair() }
      const socket = create(endpoint, {
        headers: { "x-codevisor-ticket": issued.ticket },
        agent: false,
        followRedirects: false,
        handshakeTimeout: timeout,
        maxPayload: MAX_RELAY_MESSAGE_BYTES,
        perMessageDeflate: false
      })
      return await connect(target, identity, socket, signal, timeout)
    } catch {
      throw unavailable()
    }
  }
}
