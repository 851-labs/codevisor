import {
  CLOUD_PROTOCOL_VERSION,
  CONNECTED_AGENTS_FEATURE,
  decodeHubToApp,
  encodeCloudFrame,
  MACHINE_PEERS_FEATURE,
  type HubToApp
} from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import {
  CONNECTED_AGENT_TICKET_PATH,
  CONNECTED_AGENTS_PATH,
  ConnectedAgentsBody,
  ConnectedAgentTicketBody
} from "@codevisor/cloud-realtime"
import { SELF } from "cloudflare:test"
import { describe, expect, it } from "vitest"

import {
  BASE,
  connectMachine,
  connectSocket,
  devLogin,
  hasTag,
  machineRelayHeader,
  sendRelay,
  SocketReader
} from "./cloud-test-support.js"
import type { CombinedBindings } from "./harness/worker.js"
import { readJson } from "./json-test-support.js"
import {
  ErrorBody,
  grant,
  cloud,
  refresh,
  RESOURCE,
  send,
  signIn,
  type Browser
} from "./oauth-test-support.js"

const capable = { features: [MACHINE_PEERS_FEATURE, CONNECTED_AGENTS_FEATURE] }

const open = (channelId: string) => ({ t: "open", channelId, seq: 0, ephemeralKey: "key" }) as const

const exchange = (bindings: CombinedBindings, accessToken: string) =>
  send(bindings, CONNECTED_AGENT_TICKET_PATH, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` }
  })

const ticketFor = async (accessToken: string): Promise<ConnectedAgentTicketBody> => {
  const response = await exchange(cloud, accessToken)
  expect(response.status).toBe(200)
  return readJson(response, ConnectedAgentTicketBody)
}

const joinAs = async (issued: ConnectedAgentTicketBody, deviceId = issued.grant.deviceId) => {
  const socket = await connectSocket({ "x-codevisor-ticket": issued.ticket })
  const reader = new SocketReader(socket, decodeHubToApp)
  const closed = new Promise<number>((resolve) => {
    socket.addEventListener("close", (event) => resolve(event.code))
  })
  socket.send(
    encodeCloudFrame({
      t: "hello",
      protocol: CLOUD_PROTOCOL_VERSION,
      device: {
        deviceId,
        kind: "app",
        name: issued.grant.clientName,
        publicKey: generateDeviceKeyPair().publicKey
      }
    })
  )
  return { socket, reader, closed }
}

const nextOfKind = async <Kind extends HubToApp["t"]>(
  reader: { next: () => Promise<HubToApp> },
  kind: Kind
): Promise<Extract<HubToApp, { t: Kind }>> => {
  for (;;) {
    const frame = await reader.next()
    if (hasTag(frame, kind)) return frame
  }
}

const listing = async (browser: Browser, bindings: CombinedBindings = cloud) => {
  const response = await send(bindings, CONNECTED_AGENTS_PATH, { headers: browser })
  expect(response.status).toBe(200)
  return readJson(response, ConnectedAgentsBody)
}

const listApps = async (browser: Browser) => (await listing(browser)).apps

const revoke = (browser: Browser, clientId: string) =>
  send(cloud, `${CONNECTED_AGENTS_PATH}/${clientId}`, { method: "DELETE", headers: browser })

describe("connected agents", () => {
  it("joins the account as a device that only reaches machines that accept it", async () => {
    const token = await devLogin()
    const machine = await connectMachine(token, "studio", undefined, capable)
    const legacy = await connectMachine(token, "legacy", undefined, {
      features: [MACHINE_PEERS_FEATURE]
    })
    const { tokens } = await grant(cloud)
    const issued = await ticketFor(tokens.access_token)
    expect(issued.grant.deviceId).toBe(`connected-agent:${issued.grant.id}`)
    expect(issued.grant.clientName).toBe("Claude Code")

    const app = await joinAs(issued)
    const welcome = await app.reader.nextFrame("welcome")
    const listed = (deviceId: string) => welcome.machines.find((m) => m.deviceId === deviceId)
    expect(listed(machine.deviceId)).toMatchObject({ online: true, connectedAgents: true })
    expect(listed(legacy.deviceId)?.connectedAgents).toBeUndefined()

    sendRelay(app.socket, { machineId: machine.deviceId, frame: open("g-1") })
    expect(machineRelayHeader(await machine.reader.nextEnvelope())).toMatchObject({
      peerKind: "connected-agent",
      peerDeviceId: issued.grant.deviceId
    })

    sendRelay(app.socket, { machineId: legacy.deviceId, frame: open("g-2") })
    expect(await nextOfKind(app.reader, "error")).toMatchObject({
      code: "unknown-machine",
      machineId: legacy.deviceId,
      channelId: "g-2"
    })
  })

  it("refuses a connected agent that claims another device", async () => {
    const { tokens } = await grant(cloud)
    const issued = await ticketFor(tokens.access_token)
    const app = await joinAs(issued, "some-other-device")
    expect(await app.closed).toBe(4000)
  })

  it("issues tickets only for live grants", async () => {
    const { tokens } = await grant(cloud)
    expect((await exchange(cloud, "not-a-token")).status).toBe(401)
    expect((await send(cloud, CONNECTED_AGENT_TICKET_PATH, { method: "POST" })).status).toBe(401)
    const [header, payload] = tokens.access_token.split(".")
    const forged = `${header}.${payload}.${"A".repeat(86)}`
    expect((await exchange(cloud, forged)).status).toBe(401)
  })

  it("lists connected agents and cuts one off at once when revoked", async () => {
    const { browser, clientId, tokens } = await grant(cloud)
    expect(await listApps(browser)).toContainEqual(
      expect.objectContaining({ clientId, name: "Claude Code" })
    )
    const issued = await ticketFor(tokens.access_token)
    const app = await joinAs(issued)
    await app.reader.nextFrame("welcome")

    expect((await revoke(browser, clientId)).status).toBe(204)
    expect(await app.closed).toBe(4201)
    expect((await exchange(cloud, tokens.access_token)).status).toBe(401)
    const rejoin = await SELF.fetch(`${BASE}/connect`, {
      headers: { Upgrade: "websocket", "x-codevisor-ticket": issued.ticket }
    })
    expect(rejoin.status).toBe(401)
    const refreshed = await refresh(cloud, clientId, tokens.refresh_token)
    expect((await readJson(refreshed, ErrorBody)).error).toBe("invalid_grant")
    expect((await listApps(browser)).map((listedApp) => listedApp.clientId)).not.toContain(clientId)
    expect((await revoke(browser, clientId)).status).toBe(404)
  })

  it("gives every signed-in account the MCP URL", async () => {
    expect((await listing(await signIn(cloud))).mcpUrl).toBe(RESOURCE)
  })

  it("keeps each account's connected agents to itself", async () => {
    const { browser } = await grant(cloud)
    const signedOut = await send(cloud, CONNECTED_AGENTS_PATH)
    expect(signedOut.status).toBe(401)
    expect((await revoke({}, "anything")).status).toBe(401)
    expect((await revoke(browser, "someone-elses-client")).status).toBe(404)
  })
})
