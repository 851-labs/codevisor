import { randomBytes, randomUUID } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { inflateRawSync } from "node:zlib"

import {
  decodeRelayEnvelopes,
  encodeRelayEnvelopes,
  type HubInboxItem,
  type HubToMachine,
  type MachineToHub,
  type RelayFrameHeader,
  type RelayPeerKind
} from "@codevisor/api"
import {
  generateDeviceKeyPair,
  openChannel,
  sealJson,
  toBase64Url,
  type ChannelCipher,
  type CloudKeyPair
} from "@codevisor/cloud-crypto"
import { onTestFinished, vi } from "vitest"
import { WebSocket, WebSocketServer } from "ws"

import { parsed, portOf, shaped } from "./reading.js"
import { openRoles } from "./stand-in-roles.js"
import { setForTest } from "./stand-in-server.js"

export const SESSION_TOKEN = "stand-in-session"
const ROLES = "roles-v1"
const MACHINE_PEER = "machine:"

type Hello = Extract<MachineToHub, { t: "hello" }>

interface Registered {
  readonly deviceId: string
  readonly publicKey: string
  readonly key: string
  readonly addedBy?: { readonly deviceId: string; readonly name: string }
  readonly provider?: string | undefined
}

interface Invited {
  readonly deviceId: string
  readonly provider?: string | undefined
}

interface Line {
  readonly socket: WebSocket
  readonly hello: Hello
  readonly connectionId: string
}

export interface CloudAnswer {
  readonly status?: number
  readonly value: unknown
  readonly headers?: Readonly<Record<string, string>>
}

export type AnswerCloud = (
  asked: Asked
) => CloudAnswer | undefined | Promise<CloudAnswer | undefined>

export interface Asked {
  readonly method: string
  readonly path: string
  readonly body: Record<string, unknown>
  readonly raw: Buffer
  readonly key: string | undefined
}

export interface AppIdentity {
  readonly peerId: string
  readonly deviceId: string
  readonly kind?: RelayPeerKind
  readonly keys: CloudKeyPair
}

export interface AppChannel {
  readonly send: (value: unknown) => void
  readonly sendBytes: (bytes: Uint8Array) => void
  readonly grant: (bytes: number) => void
  readonly close: () => void
  readonly values: ReadonlyArray<Record<string, unknown>>
  readonly bytes: () => Buffer
  readonly granted: () => number
  readonly closed: () => string | undefined
}

interface OpenChannel {
  readonly take: (frame: RelayFrameHeader, payload: Uint8Array) => void
}

export const newApp = (more: Partial<AppIdentity> = {}): AppIdentity => ({
  peerId: randomUUID(),
  deviceId: randomUUID(),
  keys: generateDeviceKeyPair(),
  ...more
})

export const openCloud = async (welcomes: object = {}) => {
  const registered = new Map<string, Registered>()
  const lines = new Map<string, Line>()
  const resumable = new Map<string, string>()
  const channels = new Map<string, OpenChannel>()
  const heard: Array<{ readonly deviceId: string; readonly frame: MachineToHub }> = []
  const asked: Array<Asked> = []
  const answers: Array<AnswerCloud> = []
  const dropped: Array<string> = []
  const invites = new Map<string, Invited>()
  const http = createServer((request, response) => void answer(request, response))
  const sockets = new WebSocketServer({ noServer: true })

  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const parts: Array<Buffer> = []
    for await (const part of request) parts.push(Buffer.from(part))
    const raw = Buffer.concat(parts)
    const body = fieldsIn(raw, request.headers["content-type"])
    const path = request.url ?? "/"
    const method = request.method ?? "GET"
    const key = request.headers["x-api-key"]
    const question = { method, path, body, raw, key: typeof key === "string" ? key : undefined }
    asked.push(question)
    const reply = (
      status: number,
      value: unknown,
      headers: Readonly<Record<string, string>> = {}
    ): void => {
      response
        .writeHead(status, { "content-type": "application/json", ...headers })
        .end(Buffer.isBuffer(value) ? value : JSON.stringify(value))
    }
    for (const answerOne of answers) {
      const given = await answerOne(question)
      if (given !== undefined) return reply(given.status ?? 200, given.value, given.headers)
    }
    if (method === "POST" && path === "/api/auth/api-key/create") {
      if (request.headers.authorization !== `Bearer ${SESSION_TOKEN}`) return reply(401, {})
      const { deviceId, publicKey } = shaped<{ deviceId: string; publicKey: string }>(
        body["metadata"]
      )
      return reply(200, { key: register(deviceId, publicKey) })
    }
    if (method === "POST" && path === "/api/machine/invites/redeem") {
      const token = String(body["token"])
      const invited = invites.get(token)
      const inviter = lines.get(invited?.deviceId ?? "")?.hello.device
      if (inviter === undefined) return reply(410, { error: "This invite was already used" })
      invites.delete(token)
      const addedBy = { deviceId: inviter.deviceId, name: inviter.name }
      return reply(200, {
        key: register(
          String(body["deviceId"]),
          String(body["publicKey"]),
          addedBy,
          invited?.provider
        )
      })
    }
    const machine = [...registered.values()].find((known) => known.key === key)
    if (machine === undefined) return reply(path.startsWith("/api/machine/") ? 401 : 404, {})
    if (method === "POST" && path === "/api/machine/invites") {
      const token = randomBytes(24).toString("base64url")
      const { provider } = (body["ephemeral"] ?? {}) as { provider?: string }
      invites.set(token, { deviceId: machine.deviceId, provider })
      return reply(200, { token, expiresAt: "2099-01-01T00:00:00.000Z" })
    }
    if (method === "DELETE" && path === "/api/machine/self") {
      registered.delete(machine.deviceId)
      return reply(200, {})
    }
    if (method === "DELETE" && path.startsWith("/api/machine/peers/")) {
      return reply(registered.delete(path.slice("/api/machine/peers/".length)) ? 200 : 404, {})
    }
    reply(path === "/api/machine/credential" ? 200 : 404, {})
  }

  const register = (
    deviceId: string,
    publicKey: string,
    addedBy?: Registered["addedBy"],
    provider?: string
  ): string => {
    const key = randomUUID()
    registered.set(deviceId, {
      deviceId,
      publicKey,
      key,
      provider,
      ...(addedBy === undefined ? {} : { addedBy })
    })
    return key
  }

  const originOf = ({ provider, addedBy }: Registered) =>
    provider === undefined ? undefined : { provider, ownerDeviceId: addedBy?.deviceId }

  const presenceOf = ({ hello }: Line, online = true) => ({
    ...hello.device,
    kind: undefined,
    machinePeers: hello.features?.includes("machine-peers-v1") === true,
    connectedAgents: hello.features?.includes("connected-agents-v1") === true,
    addedBy: registered.get(hello.device.deviceId)?.addedBy,
    ephemeral: originOf(
      registered.get(hello.device.deviceId) ?? { deviceId: "", publicKey: "", key: "" }
    ),
    online,
    lastSeenAt: new Date().toISOString()
  })

  const say = (line: Line, frame: HubToMachine | object): void =>
    line.socket.send(JSON.stringify(frame))

  const roles = openRoles((deviceId, frame) => {
    const line = lines.get(deviceId)
    if (line !== undefined) say(line, frame)
  })

  const tellOthers = (line: Line, online: boolean): void => {
    for (const other of lines.values()) {
      if (other !== line) say(other, { t: "presence", machine: presenceOf(line, online) })
    }
  }

  const welcome = (socket: WebSocket, hello: Hello): Line => {
    const { deviceId } = hello.device
    const held = hello.resume === undefined ? undefined : resumable.get(hello.resume)
    const line = { socket, hello, connectionId: held ?? randomUUID() }
    const resume = randomUUID()
    resumable.set(resume, line.connectionId)
    lines.set(deviceId, line)
    say(line, {
      t: "welcome",
      protocol: 2,
      connectionId: line.connectionId,
      resume,
      resumed: held !== undefined,
      machines: [...lines.values()].map((other) => presenceOf(other)),
      features: [ROLES],
      ...welcomes
    })
    tellOthers(line, true)
    return line
  }

  const carry = (from: Line, message: Buffer): void => {
    for (const { header, payload } of decodeRelayEnvelopes(message)) {
      const { peerId, machineId, frame } = shaped<{
        peerId?: string
        machineId?: string
        frame: RelayFrameHeader
      }>(header)
      const sender = from.hello.device
      if (peerId?.startsWith(MACHINE_PEER)) {
        deliverIfThere(
          peerId.slice(MACHINE_PEER.length),
          { machineId: sender.deviceId, frame },
          payload
        )
      } else if (peerId !== undefined) {
        channels.get(frame.channelId)?.take(frame, payload)
      } else if (machineId !== undefined) {
        const identity = {
          peerPublicKey: sender.publicKey,
          peerDeviceId: sender.deviceId,
          peerKind: "machine"
        }
        deliverIfThere(
          machineId,
          { peerId: `${MACHINE_PEER}${sender.deviceId}`, ...identity, frame },
          payload
        )
      }
    }
  }

  const deliverIfThere = (deviceId: string, header: object, payload: Uint8Array): void => {
    if (lines.has(deviceId)) deliver(deviceId, header, payload)
  }

  const deliver = (deviceId: string, header: object, payload: Uint8Array): void => {
    const line = lines.get(deviceId)
    if (line === undefined) throw new Error(`${deviceId} isn't connected`)
    line.socket.send(encodeRelayEnvelopes([{ header, payload }]))
  }

  http.on("upgrade", (request, socket, head) => {
    const machine = [...registered.values()].find(({ key }) => key === request.headers["x-api-key"])
    if (request.url !== "/connect" || machine === undefined) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n")
      return
    }
    sockets.handleUpgrade(request, socket, head, (accepted) => {
      let line: Line | undefined
      accepted.on("message", (data: Buffer, isBinary) => {
        if (isBinary) return line === undefined ? undefined : carry(line, data)
        const frame = parsed<MachineToHub>(data.toString())
        heard.push({ deviceId: machine.deviceId, frame })
        if (frame.t === "hello") line = welcome(accepted, frame)
        roles.hear(machine.deviceId, frame)
        if (frame.t === "ping") accepted.send(JSON.stringify({ t: "pong" }))
      })
      accepted.on("close", () => {
        if (line === undefined || lines.get(machine.deviceId) !== line) return
        lines.delete(machine.deviceId)
        roles.gone(machine.deviceId)
        tellOthers(line, false)
      })
    })
  })

  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done))
  onTestFinished(() => {
    for (const line of lines.values()) line.socket.terminate()
    http.closeAllConnections()
    http.close()
  })
  const url = `http://127.0.0.1:${portOf(http)}`
  if (process.env["CODEVISOR_DEV_INSTANCE_ID"] !== undefined) {
    setForTest("CODEVISOR_DEV_CLOUD_URL", url)
  }

  const open = (
    app: AppIdentity,
    deviceId: string,
    channelType: string,
    params: unknown,
    more: { readonly compress?: boolean; readonly flowControl?: boolean } = {}
  ): AppChannel => {
    const carryTo = (frame: RelayFrameHeader, payload: Uint8Array): void =>
      deliver(
        deviceId,
        {
          peerId: app.peerId,
          peerPublicKey: app.keys.publicKey,
          peerDeviceId: app.deviceId,
          ...(app.kind === undefined ? {} : { peerKind: app.kind }),
          frame
        },
        payload
      )
    const publicKey = registered.get(deviceId)?.publicKey ?? ""
    const opened = openAppChannel(app, publicKey, { channelType, params, ...more }, carryTo)
    channels.set(opened.channelId, opened)
    return opened
  }

  const drop = (deviceId: string, kind: HubInboxItem["kind"], payload: object): string => {
    const itemId = randomUUID()
    const { publicKey, secretKey } = generateDeviceKeyPair()
    const { cipher, ephemeralPublicKey } = openChannel(
      secretKey,
      registered.get(deviceId)?.publicKey ?? ""
    )
    const sealed = toBase64Url(
      sealJson(cipher, itemId, "opener-to-responder", 0, { itemId, ...payload })
    )
    const item = { itemId, kind, sender: publicKey, ephemeralKey: ephemeralPublicKey, sealed }
    dropped.push(itemId)
    say(lines.get(deviceId)!, { t: "inbox-item", ...item })
    return itemId
  }

  return {
    url,
    drop,
    dropped,
    enroll: register,
    asked,
    answers,
    heard,
    open,
    lineOf: (deviceId: string) => lines.get(deviceId),
    say: (deviceId: string, frame: object) => say(lines.get(deviceId)!, frame),
    isOnline: (deviceId: string) => lines.has(deviceId),
    holderOf: roles.holder,
    isRegistered: (deviceId: string) => registered.has(deviceId),
    forgetSessions: () => resumable.clear(),
    cut: (deviceId: string) => lines.get(deviceId)?.socket.terminate(),
    waitForLine: (deviceId: string, not?: unknown) =>
      vi.waitFor(
        () => {
          const line = lines.get(deviceId)
          if (line === undefined || line === not) throw new Error(`${deviceId} isn't connected`)
          return line
        },
        { timeout: 7_000, interval: 20 }
      )
  }
}

export type StandInCloud = Awaited<ReturnType<typeof openCloud>>

export const openAppChannel = (
  app: Pick<AppIdentity, "keys">,
  machineKey: string,
  opening: { readonly channelType: string; readonly params: unknown; readonly compress?: boolean },
  carry: (frame: RelayFrameHeader, payload: Uint8Array) => void
): AppChannel & OpenChannel & { readonly channelId: string } => {
  const channelId = randomUUID()
  const { cipher, ephemeralPublicKey } = openChannel(app.keys.secretKey, machineKey)
  const isBytes = opening.channelType === "byte-stream"
  const framed = (text: string): Uint8Array => {
    const bytes = Buffer.from(text)
    return opening.compress === true ? Buffer.concat([Buffer.from([0]), bytes]) : bytes
  }
  const values: Array<Record<string, unknown>> = []
  const pieces: Array<Buffer> = []
  let nextSend = 0
  let nextReceive = 0
  let granted = 0
  let ending: string | undefined
  const sendSealed = (bytes: Uint8Array): void => {
    const seq = nextSend++
    carry({ t: "data", channelId, seq }, cipher.seal(channelId, "opener-to-responder", seq, bytes))
  }
  const sealed = cipher.seal(
    channelId,
    "opener-to-responder",
    nextSend++,
    Buffer.from(JSON.stringify(opening))
  )
  carry({ t: "open", channelId, seq: 0, ephemeralKey: ephemeralPublicKey }, sealed)
  return {
    channelId,
    values,
    send: (value) => sendSealed(framed(JSON.stringify(value))),
    sendBytes: sendSealed,
    grant: (bytes) => carry({ t: "credit", channelId, seq: nextSend++, bytes }, new Uint8Array()),
    close: () =>
      carry({ t: "close", channelId, seq: nextSend++, reason: "done" }, new Uint8Array()),
    bytes: () => Buffer.concat(pieces),
    granted: () => granted,
    closed: () => ending,
    take: (frame, payload) => {
      if (frame.t === "close") {
        ending ??= frame.reason
        return
      }
      if (frame.seq !== nextReceive++)
        throw new Error(`expected frame ${nextReceive - 1}, got ${frame.seq}`)
      if (frame.t === "credit") granted += frame.bytes
      if (frame.t !== "data") return
      const plain = opened(cipher, channelId, frame.seq, payload)
      if (isBytes) pieces.push(plain)
      else values.push(parsed<Record<string, unknown>>(unframed(plain, opening.compress === true)))
    }
  }
}

const fieldsIn = (raw: Buffer, type: string | undefined): Record<string, unknown> => {
  if (raw.length === 0 || type === "application/octet-stream") return {}
  return parsed<Record<string, unknown>>(raw.toString())
}

const opened = (
  cipher: ChannelCipher,
  channelId: string,
  seq: number,
  payload: Uint8Array
): Buffer => Buffer.from(cipher.open(channelId, "responder-to-opener", seq, payload))

const unframed = (plain: Buffer, isFramed: boolean): string => {
  if (!isFramed) return plain.toString()
  const rest = plain.subarray(1)
  return (plain[0] === 1 ? inflateRawSync(rest) : rest).toString()
}
