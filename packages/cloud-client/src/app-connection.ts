import {
  CLOUD_PROTOCOL_VERSION,
  decodeHubToApp,
  encodeCloudFrame,
  encodeRelayEnvelopes,
  GATEWAY_CHANNEL_TYPE,
  parseHubToAppRelayHeader,
  type AppRelayHeader,
  type CloudMachinePresence,
  type HubToApp,
  type RelayFrameHeader
} from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"

import { ChannelOpener } from "./channel-opener.js"
import {
  requestOverGatewayChannel,
  type GatewayExchange,
  type GatewayRequestOptions
} from "./gateway-channel.js"
import { decodeRelayBatch } from "./hub-frames.js"
import { ChannelOpenError } from "./machine-peers.js"
import { isCredentialRejection, type CancelTimeout, type SocketFactory } from "./machine-socket.js"
import type { CloudSocket } from "./machine-socket.js"

export const APP_WELCOME_TIMEOUT_MS = 15_000
export const APP_PING_INTERVAL_MS = 25_000
const CLOSE_REVOKED = 4201

export interface AppTicket {
  readonly ticket: string
  readonly deviceId: string
  readonly name: string
}

export type AppConnectionFailure = "revoked" | "unreachable"

export class AppConnectionError extends Error {
  override readonly name = "AppConnectionError"
  constructor(
    readonly reason: AppConnectionFailure,
    message: string
  ) {
    super(message)
  }
}

export interface AppConnectionOptions {
  readonly realtimeUrl: string
  readonly socketFactory: SocketFactory
  readonly ticket: () => Promise<AppTicket>
  readonly onRevoked?: () => void
  readonly scheduleTimeout?: (callback: () => void, delayMs: number) => CancelTimeout
}

interface Live {
  readonly socket: CloudSocket
  readonly opener: ChannelOpener
  machines: Map<string, CloudMachinePresence>
  awaitingPong: boolean
  cancelPing: CancelTimeout | undefined
}

export class AppConnection {
  #live: Live | undefined
  #connecting: Promise<Live> | undefined
  #revoked = false

  constructor(private readonly options: AppConnectionOptions) {}

  get revoked(): boolean {
    return this.#revoked
  }

  async machines(): Promise<ReadonlyArray<CloudMachinePresence>> {
    return [...(await this.#ready()).machines.values()]
  }

  knownMachines(): ReadonlyArray<CloudMachinePresence> | undefined {
    const live = this.#live
    return live === undefined ? undefined : [...live.machines.values()]
  }

  async request(
    deviceId: string,
    body: string,
    options: GatewayRequestOptions = {}
  ): Promise<GatewayExchange> {
    const live = await this.#ready()
    return requestOverGatewayChannel(() => this.#open(live, deviceId), body, options)
  }

  close(): void {
    const live = this.#live
    this.#live = undefined
    if (live === undefined) return
    this.#drop(live)
    live.socket.close(1000, "closing")
  }

  #open(live: Live, deviceId: string) {
    if (this.#live !== live) {
      throw new ChannelOpenError("not-connected", "not connected to the cloud relay")
    }
    const target = live.machines.get(deviceId)
    if (target === undefined) {
      throw new ChannelOpenError("unknown-machine", "no such machine on this account")
    }
    if (!target.online) throw new ChannelOpenError("machine-offline", "the machine is offline")
    if (target.connectedAgents !== true) {
      throw new ChannelOpenError(
        "machine-outdated",
        "the machine runs a Codevisor version that apps can't reach"
      )
    }
    return live.opener.open(target, GATEWAY_CHANNEL_TYPE)
  }

  #ready(): Promise<Live> {
    if (this.#revoked) {
      return Promise.reject(new AppConnectionError("revoked", "access was revoked"))
    }
    if (this.#live !== undefined) return Promise.resolve(this.#live)
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = undefined
    })
    return this.#connecting
  }

  async #connect(): Promise<Live> {
    const issued = await this.options.ticket()
    const keys = generateDeviceKeyPair()
    const base = this.options.realtimeUrl.replace(/\/+$/, "").replace(/^http/, "ws")
    const socket = this.options.socketFactory(`${base}/connect`, {
      "x-codevisor-ticket": issued.ticket
    })
    const live: Live = {
      socket,
      opener: new ChannelOpener({
        secretKey: keys.secretKey,
        sendEnvelope: (machineId, frame, payload) => this.#send(socket, machineId, frame, payload)
      }),
      machines: new Map(),
      awaitingPong: false,
      cancelPing: undefined
    }
    return new Promise<Live>((resolve, reject) => {
      let settled = false
      const fail = (error: AppConnectionError): void => {
        if (settled) return
        settled = true
        cancelWelcome()
        reject(error)
      }
      const cancelWelcome = this.#schedule(() => {
        fail(new AppConnectionError("unreachable", "the cloud relay did not answer"))
        socket.close(1000, "welcome timeout")
      }, APP_WELCOME_TIMEOUT_MS)
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      socket.onopen = () => {
        socket.send(
          encodeCloudFrame({
            t: "hello",
            protocol: CLOUD_PROTOCOL_VERSION,
            device: {
              deviceId: issued.deviceId,
              kind: "app",
              name: issued.name,
              publicKey: keys.publicKey
            }
          })
        )
      }
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      socket.onmessage = (data) => {
        if (typeof data !== "string") {
          this.#onRelayBatch(live, data)
          return
        }
        const frame = decodeFrame(data)
        if (frame?.t === "welcome" && !settled) {
          settled = true
          cancelWelcome()
          live.machines = new Map(frame.machines.map((machine) => [machine.deviceId, machine]))
          this.#live = live
          this.#keepAlive(live)
          resolve(live)
          return
        }
        if (frame !== undefined) this.#onFrame(live, frame)
      }
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      socket.onclose = (code) => {
        if (code === CLOSE_REVOKED) this.#revoke()
        fail(
          new AppConnectionError(
            this.#revoked ? "revoked" : "unreachable",
            this.#revoked ? "access was revoked" : `the cloud relay closed (${code})`
          )
        )
        this.#lost(live)
      }
      socket.onrejected = (status) => {
        if (isCredentialRejection(status)) this.#revoke()
        fail(
          new AppConnectionError(
            this.#revoked ? "revoked" : "unreachable",
            `the cloud relay refused the connection (${status})`
          )
        )
      }
    })
  }

  #onFrame(live: Live, frame: HubToApp): void {
    switch (frame.t) {
      case "presence": {
        const machines = new Map(live.machines)
        if (frame.removed === true) machines.delete(frame.machine.deviceId)
        else machines.set(frame.machine.deviceId, frame.machine)
        live.machines = machines
        if (!frame.machine.online || frame.removed === true) {
          live.opener.dropMachine(frame.machine.deviceId)
        }
        return
      }
      case "machine-reset":
        live.opener.dropMachine(frame.machineId)
        return
      case "error":
        if (frame.machineId !== undefined) {
          live.opener.handleHubError(frame.machineId, frame.channelId)
        }
        return
      case "pong":
        live.awaitingPong = false
        return
      case "welcome":
        return
    }
  }

  #onRelayBatch(live: Live, data: Uint8Array): void {
    for (const envelope of decodeRelayBatch(data) ?? []) {
      const header = parseHubToAppRelayHeader(envelope.header)
      if (header === undefined) continue
      live.opener.handleRelay(header.machineId, header.frame, envelope.payload)
    }
  }

  #send(
    socket: CloudSocket,
    machineId: string,
    frame: RelayFrameHeader,
    payload: Uint8Array = new Uint8Array(0)
  ): void {
    const header: AppRelayHeader = { machineId, frame }
    try {
      socket.send(encodeRelayEnvelopes([{ header, payload }]))
    } catch {}
  }

  #keepAlive(live: Live): void {
    const ping = (): void => {
      if (this.#live !== live) return
      if (live.awaitingPong) {
        live.socket.close(1000, "heartbeat timeout")
        this.#lost(live)
        return
      }
      live.awaitingPong = true
      try {
        live.socket.send(encodeCloudFrame({ t: "ping" }))
      } catch {}
      live.cancelPing = this.#schedule(ping, APP_PING_INTERVAL_MS)
    }
    live.cancelPing = this.#schedule(ping, APP_PING_INTERVAL_MS)
  }

  #lost(live: Live): void {
    if (this.#live === live) this.#live = undefined
    this.#drop(live)
  }

  #drop(live: Live): void {
    live.cancelPing?.()
    live.cancelPing = undefined
    live.opener.dropAll()
  }

  #revoke(): void {
    if (this.#revoked) return
    this.#revoked = true
    this.options.onRevoked?.()
  }

  #schedule(callback: () => void, delayMs: number): CancelTimeout {
    if (this.options.scheduleTimeout !== undefined) {
      return this.options.scheduleTimeout(callback, delayMs)
    }
    const timer = setTimeout(callback, delayMs)
    return () => clearTimeout(timer)
  }
}

const decodeFrame = (data: string): HubToApp | undefined => {
  try {
    return decodeHubToApp(data)
  } catch {
    return undefined
  }
}
