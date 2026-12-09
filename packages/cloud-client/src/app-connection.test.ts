import {
  CLOUD_PROTOCOL_VERSION,
  decodeAppToHub,
  decodeRelayEnvelopes,
  encodeCloudFrame,
  encodeRelayEnvelopes,
  GATEWAY_CHANNEL_TYPE,
  parseAppRelayHeader,
  type AppToHub,
  type CloudMachinePresence,
  type HubToApp,
  type RelayFrameHeader
} from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { describe, expect, it } from "vitest"

import { AppConnection, AppConnectionError } from "./app-connection.js"
import { ChannelReceiver } from "./channel-receiver.js"
import { GatewayChannelError, gatewayChannelHandler } from "./gateway-channel.js"
import type { ChannelPeer } from "./incoming-channel.js"
import type { CloudSocket } from "./machine-socket.js"

const APP_DEVICE = "connected-agent:grant-1"
const machineKeys = generateDeviceKeyPair()

const presence = (overrides: Partial<CloudMachinePresence> = {}): CloudMachinePresence => ({
  deviceId: "device-studio",
  serverId: "machine-studio",
  name: "Studio",
  publicKey: machineKeys.publicKey,
  online: true,
  lastSeenAt: "2100-01-01T00:00:00.000Z",
  connectedAgents: true,
  ...overrides
})

class AppSocket implements CloudSocket {
  frames: AppToHub[] = []
  closed: number | undefined
  onopen: (() => void) | null = null
  onmessage: ((data: string | Uint8Array) => void) | null = null
  onclose: ((code: number) => void) | null = null
  onrejected: ((status: number) => void) | null = null

  constructor(
    readonly headers: Record<string, string>,
    private readonly hub: FakeHub
  ) {}

  send(data: string | Uint8Array): void {
    if (typeof data === "string") {
      this.frames.push(decodeAppToHub(data))
      return
    }
    for (const envelope of decodeRelayEnvelopes(data)) {
      const header = parseAppRelayHeader(envelope.header)
      if (header !== undefined) this.hub.toMachine(header.machineId, header.frame, envelope.payload)
    }
  }

  close(code?: number): void {
    this.closed = code
  }

  receive(frame: HubToApp): void {
    this.onmessage?.(encodeCloudFrame(frame))
  }

  closeFromHub(code: number): void {
    this.onclose?.(code)
  }
}

class FakeHub {
  sockets: AppSocket[] = []
  calls: Array<{ request: string; peer: ChannelPeer }> = []
  answer: (request: string) => Promise<string> = async (request) =>
    JSON.stringify({ result: JSON.parse(request) })
  readonly machine: ChannelReceiver

  constructor() {
    this.machine = new ChannelReceiver({
      secretKey: machineKeys.secretKey,
      channelHandlers: {
        [GATEWAY_CHANNEL_TYPE]: gatewayChannelHandler(
          async (request, _signal, peer) => {
            this.calls.push({ request, peer })
            return { status: 200, body: await this.answer(request) }
          },
          () => undefined
        )
      },
      sendEnvelope: (_peerId, frame, payload) => this.toApp(frame, payload),
      ready: () => true
    })
  }

  get socket(): AppSocket {
    const socket = this.sockets.at(-1)
    if (socket === undefined) throw new Error("no socket")
    return socket
  }

  toMachine(machineId: string, frame: RelayFrameHeader, payload: Uint8Array): void {
    this.machine.handleRelay(
      "app-peer",
      frame,
      payload,
      this.socket.frames[0]?.t === "hello" ? this.socket.frames[0].device.publicKey : "",
      APP_DEVICE,
      "connected-agent"
    )
    void machineId
  }

  toApp(frame: RelayFrameHeader, payload: Uint8Array = new Uint8Array(0)): void {
    this.socket.onmessage?.(
      encodeRelayEnvelopes([{ header: { machineId: "device-studio", frame }, payload }])
    )
  }

  welcome(machines: ReadonlyArray<CloudMachinePresence> = [presence()]): void {
    this.socket.onopen?.()
    this.socket.receive({
      t: "welcome",
      protocol: CLOUD_PROTOCOL_VERSION,
      connectionId: "c-1",
      machines: [...machines]
    })
  }
}

const connect = (machines?: ReadonlyArray<CloudMachinePresence>) => {
  const hub = new FakeHub()
  let tickets = 0
  let revoked = 0
  const connection = new AppConnection({
    realtimeUrl: "https://cloud.example",
    socketFactory: (url, headers) => {
      expect(url).toBe("wss://cloud.example/connect")
      const socket = new AppSocket(headers, hub)
      hub.sockets.push(socket)
      queueMicrotask(() => hub.welcome(machines))
      return socket
    },
    ticket: async () => {
      tickets += 1
      return { ticket: `ticket-${tickets}`, deviceId: APP_DEVICE, name: "Claude" }
    },
    onRevoked: () => {
      revoked += 1
    }
  })
  return { hub, connection, tickets: () => tickets, revoked: () => revoked }
}

const call = { path: "linear.search", args: { q: "open" } }

describe("an app connected to the account", () => {
  it("joins as its grant's device and calls a machine's gateway as a connected agent", async () => {
    const { hub, connection } = connect()

    const answer = await connection.request("device-studio", JSON.stringify(call))

    expect(hub.socket.headers).toEqual({ "x-codevisor-ticket": "ticket-1" })
    expect(hub.socket.frames[0]).toMatchObject({
      t: "hello",
      device: { deviceId: APP_DEVICE, kind: "app", name: "Claude" }
    })
    expect(JSON.parse(answer.body)).toEqual({ result: call })
    expect(hub.calls[0]?.peer).toMatchObject({ deviceId: APP_DEVICE, kind: "connected-agent" })
  })

  it("lists the account's machines as the hub reports them", async () => {
    const { hub, connection } = connect()
    expect((await connection.machines()).map((machine) => machine.name)).toEqual(["Studio"])

    hub.socket.receive({ t: "presence", machine: presence({ name: "Laptop", deviceId: "d-2" }) })
    expect((await connection.machines()).map((machine) => machine.name)).toEqual([
      "Studio",
      "Laptop"
    ])
  })

  it("won't open a channel to a machine too old to accept apps", async () => {
    const { connection } = connect([presence({ connectedAgents: undefined })])
    const failure = await connection.request("device-studio", "{}").catch((cause) => cause)
    expect(failure).toBeInstanceOf(GatewayChannelError)
    expect(failure).toMatchObject({ phase: "before-send", closeReason: "unsupported" })
  })

  it("loses a call in flight when its machine goes offline", async () => {
    const { hub, connection } = connect()
    const started = Promise.withResolvers<void>()
    hub.answer = () => {
      started.resolve()
      return new Promise<string>(() => undefined)
    }

    const pending = connection.request("device-studio", JSON.stringify(call))
    await started.promise
    hub.socket.receive({ t: "presence", machine: presence({ online: false }) })

    const failure = await pending.catch((cause) => cause)
    expect(failure).toBeInstanceOf(GatewayChannelError)
    expect(failure).toMatchObject({ phase: "in-flight", reason: "peer-gone" })
  })

  it("reconnects with a fresh ticket after the relay drops it", async () => {
    const { hub, connection, tickets } = connect()
    await connection.machines()

    hub.socket.closeFromHub(1006)
    await connection.machines()

    expect(tickets()).toBe(2)
    expect(hub.socket.headers).toEqual({ "x-codevisor-ticket": "ticket-2" })
  })

  it("stops for good once its access is revoked", async () => {
    const { hub, connection, tickets, revoked } = connect()
    await connection.machines()

    hub.socket.closeFromHub(4201)

    expect(revoked()).toBe(1)
    expect(connection.revoked).toBe(true)
    const failure = await connection.machines().catch((cause) => cause)
    expect(failure).toBeInstanceOf(AppConnectionError)
    expect(failure).toMatchObject({ reason: "revoked" })
    expect(tickets()).toBe(1)
  })

  it("treats a refused ticket as revoked", async () => {
    const hub = new FakeHub()
    const connection = new AppConnection({
      realtimeUrl: "https://cloud.example",
      socketFactory: (_url, headers) => {
        const socket = new AppSocket(headers, hub)
        hub.sockets.push(socket)
        queueMicrotask(() => socket.onrejected?.(401))
        return socket
      },
      ticket: async () => ({ ticket: "t", deviceId: APP_DEVICE, name: "Claude" })
    })
    await expect(connection.machines()).rejects.toMatchObject({ reason: "revoked" })
  })
})
