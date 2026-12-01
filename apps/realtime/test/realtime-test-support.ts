import {
  CLOUD_PROTOCOL_VERSION,
  decodeHubToApp,
  decodeHubToMachine,
  encodeCloudFrame,
  type HubToApp,
  type HubToMachine
} from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import {
  accountPath,
  CONNECT_TICKET_LIFETIME_MS,
  DEV_REALTIME_SIGNING_KEY,
  realtimeSigner,
  type ConnectTicket
} from "@codevisor/cloud-realtime"
import { SELF } from "cloudflare:test"
import { expect } from "vitest"

export const BASE = "http://localhost:8788"

const signer = realtimeSigner(DEV_REALTIME_SIGNING_KEY)

export const ticketFor = (
  claims: Pick<ConnectTicket, "userId" | "kind"> & Partial<ConnectTicket>
): Promise<string> =>
  signer.signConnectTicket({
    issuedAtMs: Date.now(),
    expiresAtMs: Date.now() + CONNECT_TICKET_LIFETIME_MS,
    ...claims
  })

export const internal = async (
  userId: string,
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<Response> =>
  SELF.fetch(`${BASE}${accountPath(userId, path)}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${await signer.internalToken()}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" })
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
  })

export const upgrade = (headers: Record<string, string>): Promise<Response> =>
  SELF.fetch(`${BASE}/connect`, { headers: { Upgrade: "websocket", ...headers } })

export interface OpenSocket<Frame> {
  readonly socket: WebSocket
  readonly next: () => Promise<Frame>
  readonly closed: Promise<number>
}

export const connectMachine = async (
  userId: string,
  deviceId = crypto.randomUUID(),
  headers: Record<string, string> = {}
): Promise<OpenSocket<HubToMachine>> => {
  const ticket = await ticketFor({ userId, kind: "machine", deviceId })
  const opened = await open({ "x-codevisor-ticket": ticket, ...headers }, decodeHubToMachine)
  opened.socket.send(hello({ deviceId, kind: "machine", name: "Realtime Machine" }))
  expect((await opened.next()).t).toBe("welcome")
  return opened
}

export const connectApp = async (
  userId: string,
  sessionId: string
): Promise<OpenSocket<HubToApp>> => {
  const ticket = await ticketFor({ userId, kind: "app", sessionId })
  const opened = await open({ "x-codevisor-ticket": ticket }, decodeHubToApp)
  opened.socket.send(hello({ deviceId: crypto.randomUUID(), kind: "app", name: "Realtime App" }))
  expect((await opened.next()).t).toBe("welcome")
  return opened
}

const open = async <Frame>(
  headers: Record<string, string>,
  decode: (raw: string) => Frame
): Promise<OpenSocket<Frame>> => {
  const response = await upgrade(headers)
  expect(response.status).toBe(101)
  const socket = response.webSocket!
  const frames: Frame[] = []
  const waiters: Array<(frame: Frame) => void> = []
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return
    const frame = decode(event.data)
    const waiter = waiters.shift()
    if (waiter === undefined) frames.push(frame)
    else waiter(frame)
  })
  const closed = new Promise<number>((resolve) =>
    socket.addEventListener("close", (event) => resolve(event.code))
  )
  socket.accept()
  return {
    socket,
    closed,
    next: () => {
      const queued = frames.shift()
      if (queued !== undefined) return Promise.resolve(queued)
      return new Promise((resolve) => waiters.push(resolve))
    }
  }
}

export const appHello = (): string =>
  hello({ deviceId: crypto.randomUUID(), kind: "app", name: "Realtime App" })

const hello = (device: { deviceId: string; kind: "app" | "machine"; name: string }): string =>
  encodeCloudFrame({
    t: "hello",
    protocol: CLOUD_PROTOCOL_VERSION,
    device: { ...device, os: "linux", publicKey: generateDeviceKeyPair().publicKey }
  })
