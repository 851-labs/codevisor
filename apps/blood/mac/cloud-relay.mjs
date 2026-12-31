import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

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
import { generateDeviceKeyPair } from "../../../packages/cloud-crypto/src/index.ts"
import { confirmedMachine } from "../machine-keys.mjs"
import { relayRequest } from "./relay-http.mjs"
import { relayTerminal } from "./relay-terminal.mjs"

const endpoint = "wss://realtime.codevisor.dev/connect"
const protocol = CLOUD_PROTOCOL_VERSION
const utf8 = new TextDecoder("utf8", { fatal: true })
const unavailable = () => new Error("Couldn’t reach the verified machine.")

function requireValid(test) {
  if (!test) throw unavailable()
}

function peer(row, target) {
  requireValid(row?.deviceId === target.deviceId && row.serverId === target.serverId)
  requireValid(
    row.online &&
      isDeepStrictEqual(row.ephemeral, target.origin) &&
      row.publicKey === target.publicKey
  )
}

function verifyTicket(target, issued) {
  requireValid(issued?.userId === target.userId && typeof issued.ticket === "string")
  requireValid(/^[!-~]{1,8192}$/.test(issued.ticket) && typeof issued.expiresAt === "string")
  const left = Date.parse(issued.expiresAt) - Date.now()
  requireValid(left > 0 && left <= 65 * 60 * 1000)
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

    async function request(path, options) {
      requireValid(ready && !closed)
      let limit = timeout
      if (options?.upload) limit = 120000
      else if (path.startsWith("capabilities")) limit = 45000
      else if (options?.method && options.method !== "GET") limit = 30000
      try {
        const response = await relayRequest(
          opener,
          target,
          path,
          options,
          limit,
          () => socket.bufferedAmount
        )
        requireValid(!closed)
        return response
      } catch {
        throw unavailable()
      }
    }

    function terminal(path) {
      requireValid(ready && !closed)
      return relayTerminal(opener, target, path, () => socket.bufferedAmount ?? 0)
    }

    async function get(path) {
      requireValid(ready && !closed && path === "info")
      try {
        const response = await request(path)
        requireValid(response.status === 200)
        const value = await response.json()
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
        resolve({ get, request, terminal, close, active: () => !closed })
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
