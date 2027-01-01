import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"

import {
  decodeRelayEnvelopes,
  encodeRelayEnvelopes,
  type CloudTunnelInfo,
  type RelayFrameHeader
} from "@codevisor/api"
import {
  ALPN_CHANNELS,
  loadNet,
  MESSAGE_BINARY,
  MESSAGE_TEXT,
  type TunnelMessageStream
} from "@codevisor/net"
import { jsonRequest, makeServices, startWithApp } from "@codevisor/server/src/test-support.js"
import { expect, onTestFinished, test, vi } from "vitest"

import { expectPrivateFile } from "./private-file.js"
import { parsed, shaped } from "./reading.js"
import {
  newApp,
  openAppChannel,
  openCloud,
  SESSION_TOKEN,
  type AppIdentity
} from "./stand-in-cloud.js"
import { setForTest } from "./stand-in-server.js"

const PATIENCE = { timeout: 10_000, interval: 25 }
const net = loadNet()

const tunnelledMachine = async () => {
  setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")
  setForTest("CODEVISOR_NET_BIND", "127.0.0.1:0")
  setForTest("CODEVISOR_NET_PATH_POLICY", "direct-only")
  const cloud = await openCloud({ tunnel: "on", relays: [] })
  const { services } = await makeServices("server-a")
  const server = await startWithApp(services)
  const joined = await jsonRequest(server, "/v1/cloud/connect", {
    method: "POST",
    body: JSON.stringify({ serverUrl: cloud.url, sessionToken: SESSION_TOKEN })
  })
  const { deviceId } = shaped<{ deviceId: string }>(joined.body)
  const address = await vi.waitFor(() => {
    const frame = cloud.heard.map((heard) => heard.frame).find(({ t }) => t === "tunnel-addr")
    if (frame?.t !== "tunnel-addr" || frame.tunnel.directAddrs.length === 0)
      throw new Error("no address yet")
    return frame.tunnel
  }, PATIENCE)
  return { cloud, server, deviceId, address, data: dirname(services.attachments.root) }
}

const newEndpoint = async () => {
  const secretKeyHex = net.generateSecretKeyHex()
  const endpoint = await net.TunnelEndpoint.bind({
    secretKeyHex,
    relays: [],
    pathPolicy: "direct-only",
    bindAddrs: ["127.0.0.1:0"],
    alpns: []
  })
  onTestFinished(() => endpoint.close())
  return endpoint
}

const greet = async (
  endpoint: Awaited<ReturnType<typeof newEndpoint>>,
  to: CloudTunnelInfo,
  app: AppIdentity
) => {
  const relay = to.relayUrl === undefined ? {} : { relayUrl: to.relayUrl }
  const connection = await endpoint.connect(
    { endpointId: to.endpointId, directAddrs: [...to.directAddrs], ...relay },
    ALPN_CHANNELS
  )
  const stream = await connection.openMessageStream()
  const device = {
    deviceId: app.deviceId,
    kind: "app",
    name: "Phone",
    publicKey: app.keys.publicKey
  }
  await stream.send(MESSAGE_TEXT, Buffer.from(JSON.stringify({ t: "hello", protocol: 2, device })))
  return { connection, stream }
}

const machineKey = (data: string): string =>
  parsed<{ publicKey: string }>(readFileSync(join(data, "cloud.json"), "utf8")).publicKey

const fetchThrough = async (
  stream: TunnelMessageStream,
  app: AppIdentity,
  deviceId: string,
  key: string,
  path: string
) => {
  const sending: Array<Promise<void>> = []
  const channel = openAppChannel(
    app,
    key,
    { channelType: "http", params: { method: "GET", path, headers: {} } },
    (frame, payload) => {
      const message = encodeRelayEnvelopes([{ header: { machineId: deviceId, frame }, payload }])
      sending.push(stream.send(MESSAGE_BINARY, Buffer.from(message)))
    }
  )
  channel.send({ kind: "end" })
  while (channel.closed() === undefined) {
    const message = await stream.recv()
    if (message === null) throw new Error("the tunnel closed early")
    if (message.kind !== MESSAGE_BINARY) continue
    for (const { header, payload } of decodeRelayEnvelopes(message.payload)) {
      channel.take(shaped<{ frame: RelayFrameHeader }>(header).frame, payload)
    }
  }
  await Promise.all(sending)
  const chunks = channel.values
    .filter(({ kind }) => kind === "chunk")
    .map(({ data }) => String(data))
  return Buffer.concat(chunks.map((data) => Buffer.from(data, "base64url"))).toString()
}

test("serves an app the cloud vouches for over an encrypted tunnel", async () => {
  const { cloud, server, deviceId, address, data } = await tunnelledMachine()
  const app = newApp()
  const endpoint = await newEndpoint()
  expectPrivateFile(join(data, "cloud-tunnel.json"))

  const early = await greet(endpoint, address, app)
  await expect(early.stream.recv()).rejects.toThrow("not paired with this machine (code 4202)")

  const vouched = {
    deviceId: app.deviceId,
    publicKey: app.keys.publicKey,
    endpointId: endpoint.endpointId()
  }
  cloud.say(deviceId, { t: "peer-devices", devices: [vouched] })
  await vi.waitFor(async () => {
    const { stream } = await greet(endpoint, address, app)
    const answer = await stream.recv()
    expect(JSON.parse(answer?.payload.toString() ?? "{}")).toMatchObject({
      t: "welcome",
      protocol: 2
    })
    const health = await fetchThrough(stream, app, deviceId, machineKey(data), "/v1/health")
    expect(JSON.parse(health)).toEqual((await jsonRequest(server, "/v1/health")).body)
    const document = await fetchThrough(stream, app, deviceId, machineKey(data), "/v1/openapi.json")
    expect(document).toBe(await (await fetch(`${server.url}/v1/openapi.json`)).text())
  }, PATIENCE)
})

test("closes the tunnel when the machine leaves the account", async () => {
  const { cloud, server, deviceId, address } = await tunnelledMachine()
  const app = newApp()
  const endpoint = await newEndpoint()
  const vouched = {
    deviceId: app.deviceId,
    publicKey: app.keys.publicKey,
    endpointId: endpoint.endpointId()
  }
  cloud.say(deviceId, { t: "peer-devices", devices: [vouched] })
  const { connection, stream } = await vi.waitFor(async () => {
    const line = await greet(endpoint, address, app)
    expect((await line.stream.recv())?.kind).toBe(MESSAGE_TEXT)
    return line
  }, PATIENCE)
  await jsonRequest(server, "/v1/cloud/disconnect", { method: "POST" })
  expect(
    await Promise.race([stream.recv().catch(() => null), connection.closed()])
  ).not.toMatchObject({ kind: 0 })
})
