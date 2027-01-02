import { readFileSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"

import { decodeRelayEnvelopes, encodeRelayEnvelopes } from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { jsonRequest, makeServices, startWithApp } from "@codevisor/server/src/test-support.js"
import { expect, test, vi } from "vitest"
import { WebSocket } from "ws"

import { expectPrivateFile } from "./private-file.js"
import { parsed, shaped } from "./reading.js"
import {
  newApp,
  openAppChannel,
  openCloud,
  SESSION_TOKEN,
  type AppChannel,
  type AppIdentity,
  type StandInCloud
} from "./stand-in-cloud.js"
import { setForTest } from "./stand-in-server.js"

const PATIENCE = { timeout: 7_000, interval: 20 }
const BIG_BYTES = 3 * 1024 * 1024

const joinedMachine = async () => {
  setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")
  const cloud = await openCloud()
  const { services } = await makeServices("server-a")
  const server = await startWithApp(services)
  const joined = await jsonRequest(server, "/v1/cloud/connect", {
    method: "POST",
    body: JSON.stringify({
      serverUrl: cloud.url,
      sessionToken: SESSION_TOKEN,
      machineName: " Studio ",
      managedBy: "app"
    })
  })
  expect(joined.status).toBe(200)
  const { deviceId } = shaped<{ deviceId: string }>(joined.body)
  const line = await cloud.waitForLine(deviceId)
  return { cloud, server, deviceId, line, data: dirname(services.attachments.root) }
}

const ended = (channel: AppChannel) =>
  vi.waitFor(() => expect(channel.closed()).toBeDefined(), PATIENCE)

const bodyOf = (channel: AppChannel): Buffer =>
  Buffer.concat(
    channel.values
      .filter(({ kind }) => kind === "chunk")
      .map(({ data }) => Buffer.from(String(data), "base64url"))
  )

const fetchOver = async (
  cloud: StandInCloud,
  app: AppIdentity,
  deviceId: string,
  path: string,
  more: { readonly compress?: boolean; readonly flowControl?: boolean } = {}
) => {
  const channel = cloud.open(app, deviceId, "http", { method: "GET", path, headers: {} }, more)
  if (more.flowControl === true) channel.grant(64 * 1024 * 1024)
  await vi.waitFor(
    () => expect(more.flowControl !== true || channel.granted() > 0).toBe(true),
    PATIENCE
  )
  channel.send({ kind: "end" })
  await ended(channel)
  return channel
}

test("joins an account, says hello and leaves it again", async () => {
  const { cloud, server, deviceId, line, data } = await joinedMachine()

  expect(line.hello).toMatchObject({
    protocol: 2,
    device: { deviceId, kind: "machine", name: "Studio", serverId: "server-a" },
    features: ["machine-peers-v1", "connected-agents-v1"]
  })
  await vi.waitFor(async () => {
    expect((await jsonRequest(server, "/v1/cloud")).body).toEqual({
      connected: true,
      deviceId,
      state: "connected",
      serverUrl: cloud.url,
      managedBy: "app"
    })
  }, PATIENCE)
  expectPrivateFile(join(data, "cloud.json"))

  const left = await jsonRequest(server, "/v1/cloud/disconnect", { method: "POST" })
  expect(left.status).toBe(200)
  expect(cloud.asked.at(-1)).toMatchObject({ method: "DELETE", path: "/api/machine/self" })
  expect((await jsonRequest(server, "/v1/cloud")).body).toEqual({ connected: false })
  expect(existsSync(join(data, "cloud.json"))).toBe(false)
  await vi.waitFor(() => expect(cloud.isOnline(deviceId)).toBe(false), PATIENCE)
})

test("answers requests an app sends through the relay", async () => {
  const { cloud, server, deviceId } = await joinedMachine()
  const app = newApp()

  const health = await fetchOver(cloud, app, deviceId, "/v1/health")
  expect(health.closed()).toBe("done")
  expect(health.values[0]).toMatchObject({ kind: "head", status: 200 })
  expect(JSON.parse(bodyOf(health).toString())).toEqual(
    (await jsonRequest(server, "/v1/health")).body
  )

  const packed = await fetchOver(cloud, app, deviceId, "/v1/openapi.json", {
    compress: true,
    flowControl: true
  })
  const plain = await fetch(`${server.url}/v1/openapi.json`)
  expect(bodyOf(packed).toString()).toBe(await plain.text())

  const created = cloud.open(app, deviceId, "http", {
    method: "POST",
    path: "/v1/projects",
    headers: { "Content-Type": "application/json", Host: "elsewhere" }
  })
  const body = Buffer.from(
    JSON.stringify({ name: "Relayed", folderPath: dirname(import.meta.dirname) })
  )
  created.send({ kind: "chunk", data: body.subarray(0, 10).toString("base64url") })
  created.send({ kind: "chunk", data: body.subarray(10).toString("base64url") })
  created.send({ kind: "end" })
  await ended(created)
  expect(created.values[0]).toMatchObject({ status: 201 })
  expect(JSON.parse(bodyOf(created).toString())).toMatchObject({ name: "Relayed" })
})

test("sends a large upload and download with flow control", async () => {
  const { cloud, server, deviceId } = await joinedMachine()
  const app = newApp()
  const bytes = Buffer.alloc(BIG_BYTES, "0123456789abcdef")
  const upload = cloud.open(
    app,
    deviceId,
    "http",
    {
      method: "POST",
      path: "/v1/files?name=big.bin",
      headers: { "Content-Type": "application/octet-stream" }
    },
    { flowControl: true }
  )
  upload.grant(8 * 1024 * 1024)
  let sent = 0
  let spent = 0
  while (sent < bytes.length) {
    const piece = JSON.stringify({
      kind: "chunk",
      data: bytes.subarray(sent, sent + 65_536).toString("base64url")
    })
    const cost = piece.length + 16
    await vi.waitFor(() => expect(upload.granted() - spent).toBeGreaterThanOrEqual(cost), PATIENCE)
    upload.send(JSON.parse(piece))
    spent += cost
    sent += 65_536
  }
  upload.send({ kind: "end" })
  await ended(upload)
  const file = parsed<{ fileId?: string; id?: string }>(bodyOf(upload).toString())
  expect(upload.values[0]).toMatchObject({ kind: "head", status: 201 })

  const id = file.fileId ?? file.id
  const direct = await fetch(`${server.url}/v1/files/${id}`)
  const download = await fetchOver(cloud, app, deviceId, `/v1/files/${id}`, { flowControl: true })
  expect(download.values[0]).toMatchObject({ status: direct.status })
  expect(bodyOf(download).equals(Buffer.from(await direct.arrayBuffer()))).toBe(true)
})

test("carries a live event stream over a socket channel", async () => {
  const { cloud, server, deviceId } = await joinedMachine()
  const channel = cloud.open(newApp(), deviceId, "ws", { path: "/v1/events/socket?since=0" })
  await vi.waitFor(() => expect(channel.values.length).toBeGreaterThan(0), PATIENCE)
  await jsonRequest(server, "/v1/projects", {
    method: "POST",
    body: JSON.stringify({ name: "Watched", folderPath: dirname(import.meta.dirname) })
  })
  await vi.waitFor(() => {
    expect(channel.values.map(({ data }) => String(data)).join("\n")).toContain("project.created")
  }, PATIENCE)
  channel.close()
})

test("carries raw bytes to the server's own port", async () => {
  const { cloud, deviceId } = await joinedMachine()
  const channel = cloud.open(newApp(), deviceId, "byte-stream", {
    service: "codevisor-loopback",
    version: 1
  })
  channel.grant(1024 * 1024)
  await vi.waitFor(() => expect(channel.granted()).toBeGreaterThan(0), PATIENCE)
  channel.sendBytes(
    Buffer.from("GET /v1/health HTTP/1.1\r\nhost: 127.0.0.1\r\nconnection: close\r\n\r\n")
  )
  await vi.waitFor(() => expect(channel.bytes().toString()).toContain('"ok":true'), PATIENCE)
  channel.sendBytes(Buffer.alloc(0))
  await ended(channel)
  expect(channel.closed()).toBe("done")
  expect(channel.bytes().toString()).toMatch(/^HTTP\/1\.1 200 OK\r\n[^]*"ok":true/)
})

test("keeps the browser's proxy away from the server itself, also through the relay", async () => {
  const { cloud, server, deviceId } = await joinedMachine()
  const { username, password } = shaped<{ username: string; password: string }>(
    (await jsonRequest(server, "/v1/browser/proxy-session", { method: "POST" })).body
  )
  const pass = Buffer.from(`${username}:${password}`).toString("base64")
  const { port } = shaped<{ port: number }>((await jsonRequest(server, "/v1/net/direct")).body)
  const answerTo = async (request: string): Promise<string> => {
    const channel = cloud.open(newApp(), deviceId, "byte-stream", {
      service: "codevisor-loopback",
      version: 1
    })
    channel.grant(1024 * 1024)
    await vi.waitFor(() => expect(channel.granted()).toBeGreaterThan(0), PATIENCE)
    const asked = `${request} HTTP/1.1\r\nhost: a\r\nproxy-authorization: Basic ${pass}\r\nconnection: close\r\n\r\n`
    channel.sendBytes(Buffer.from(asked))
    await vi.waitFor(() => expect(channel.bytes().toString()).toContain("\r\n\r\n"), PATIENCE)
    channel.close()
    return channel.bytes().toString().split(" ")[1] ?? ""
  }

  const hosts = ["127.0.0.1", "localhost", "[::1]", "ipv4-127-0-0-1.proxy.localhost"]
  const own = hosts.flatMap((host) => [
    `CONNECT ${host}:${port}`,
    `GET http://${host}:${port}/v1/health`
  ])
  const answers = []
  for (const request of own) answers.push(`${request} → ${await answerTo(request)}`)
  expect(answers).toEqual(own.map((request) => `${request} → 403`))
  expect(await answerTo("GET http://127.0.0.1:1/")).toBe("502")
})

test("refuses what an app may not open and a device whose key changed", async () => {
  const { cloud, deviceId } = await joinedMachine()
  const app = newApp()
  const unknown = cloud.open(app, deviceId, "teleport", {})
  await ended(unknown)
  expect(unknown.closed()).toBe("unsupported")

  const elsewhere = cloud.open(app, deviceId, "http", {
    method: "GET",
    path: "http://example.com/",
    headers: {}
  })
  elsewhere.send({ kind: "end" })
  await ended(elsewhere)
  expect(elsewhere.closed()).toBe("rejected")

  await fetchOver(cloud, app, deviceId, "/v1/health")
  const imposter = cloud.open({ ...app, keys: generateDeviceKeyPair() }, deviceId, "http", {
    method: "GET",
    path: "/v1/health",
    headers: {}
  })
  await ended(imposter)
  expect(imposter.closed()).toBe("rejected")
})

test("keeps channels open while the relay connection is replaced", async () => {
  const { cloud, server, deviceId, line } = await joinedMachine()
  const channel = cloud.open(newApp(), deviceId, "ws", { path: "/v1/events/socket?since=0" })
  await vi.waitFor(() => expect(channel.values.length).toBeGreaterThan(0), PATIENCE)

  cloud.cut(deviceId)
  await jsonRequest(server, "/v1/projects", {
    method: "POST",
    body: JSON.stringify({ name: "While away", folderPath: dirname(import.meta.dirname) })
  })
  await cloud.waitForLine(deviceId, line)
  await vi.waitFor(() => {
    expect(channel.values.map(({ data }) => String(data)).join("\n")).toContain("While away")
  }, PATIENCE)
})

test("ends channels when the relay forgets the connection", async () => {
  const { cloud, deviceId, line } = await joinedMachine()
  const app = newApp()
  const channel = cloud.open(app, deviceId, "ws", { path: "/v1/events/socket?since=0" })
  await vi.waitFor(() => expect(channel.values.length).toBeGreaterThan(0), PATIENCE)
  cloud.forgetSessions()
  cloud.cut(deviceId)
  await cloud.waitForLine(deviceId, line)
  channel.send({ kind: "text", data: "still there?" })
  await ended(channel)
  expect(channel.closed()).toBe("peer-disconnected")
})

test("shows and keeps the roles the relay leases to it", async () => {
  const { cloud, server, deviceId } = await joinedMachine()
  const roles = async () => (await jsonRequest(server, "/v1/roles")).body

  await vi.waitFor(async () => {
    expect(await roles()).toMatchObject({
      machineId: deviceId,
      roles: [{ role: "sandbox-manager", holder: deviceId, held: true }]
    })
  }, PATIENCE)
  expect(cloud.holderOf("sandbox-manager")).toBe(deviceId)
})

test("lets a paired app talk to the machine directly", async () => {
  const { cloud, server, deviceId, data } = await joinedMachine()
  const app = newApp()
  await fetchOver(cloud, app, deviceId, "/v1/health")

  const stranger = await openDirect(server.url, newApp())
  await vi.waitFor(() => expect(stranger.code()).toBe(4202), PATIENCE)

  const line = await openDirect(server.url, app)
  await vi.waitFor(
    () => expect(line.controls.at(-1)).toMatchObject({ t: "welcome", protocol: 2 }),
    PATIENCE
  )
  const { publicKey } = parsed<{
    publicKey: string
  }>(readFileSync(join(data, "cloud.json"), "utf8"))
  const channel = openAppChannel(
    app,
    publicKey,
    {
      channelType: "http",
      params: { method: "GET", path: "/v1/health", headers: {} }
    },
    (frame, payload) =>
      line.socket.send(encodeRelayEnvelopes([{ header: { machineId: deviceId, frame }, payload }]))
  )
  line.take(channel.take)
  channel.send({ kind: "end" })
  await ended(channel)
  expect(channel.values[0]).toMatchObject({ kind: "head", status: 200 })
  line.socket.close()
  await vi.waitFor(() => expect(line.code()).toBe(1000), PATIENCE)
})

const openDirect = async (url: string, app: AppIdentity) => {
  const socket = new WebSocket(`${url.replace("http", "ws")}/v1/direct`)
  const controls: Array<Record<string, unknown>> = []
  let code: number | undefined
  let take: Parameters<StandInTake>[0] | undefined
  socket.on("message", (message: Buffer, isBinary) => {
    if (!isBinary) {
      controls.push(parsed<Record<string, unknown>>(message.toString()))
      return
    }
    for (const { header, payload } of decodeRelayEnvelopes(message))
      take?.(shaped<{ frame: never }>(header).frame, payload)
  })
  socket.on("close", (ending) => (code = ending))
  await new Promise((done, fail) => socket.once("open", done).once("error", fail))
  const { deviceId, keys } = app
  socket.send(
    JSON.stringify({
      t: "hello",
      protocol: 2,
      device: { deviceId, kind: "app", name: "Phone", publicKey: keys.publicKey }
    })
  )
  return { socket, controls, code: () => code, take: ((next) => (take = next)) as StandInTake }
}

type StandInTake = (take: ReturnType<typeof openAppChannel>["take"]) => void

test("lets a connected agent call tools under its own name, and nothing else", async () => {
  const { cloud, deviceId } = await joinedMachine()
  const claude = newApp({ kind: "connected-agent", deviceId: "connected-agent:grant-1" })
  const call = async (path: string, args: object) => {
    const origin = { machineId: "server-b", machineName: "Studio", sessionId: "chat-1" }
    const channel = cloud.open(claude, deviceId, "gateway", {})
    channel.send({ kind: "chunk", data: JSON.stringify({ path, args, origin }) })
    channel.send({ kind: "end" })
    await ended(channel)
    return channel.values
  }

  expect(await call("codevisor.projects.list", {})).toContainEqual(
    expect.objectContaining({ kind: "end", status: 200 })
  )
  const between = await call("fleet.upload_files", { sessionId: "chat-1", paths: ["a.txt"] })
  expect(between).toContainEqual(expect.objectContaining({ kind: "end", status: 403 }))
  expect(JSON.stringify(between)).toContain("Connected agents can only call tools")
  expect((await fetchOver(cloud, claude, deviceId, "/v1/sessions")).closed()).toBe("rejected")
})
