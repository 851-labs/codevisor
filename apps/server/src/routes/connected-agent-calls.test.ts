import { FLEET_UPLOAD_FILES_PATH } from "@codevisor/api"
import type { GatewayOrigin } from "@codevisor/mcp"
import { describe, expect, it } from "vitest"

import { makeFleetTickets, withTicket } from "../infra/fleet-tickets.js"
import { makeServices, startWithApp } from "../test-support.js"
import { postInvoke } from "./fleet-test-support.js"

const connectedAgent = {
  deviceId: "connected-agent:grant-1",
  publicKey: "app-key",
  kind: "connected-agent"
} as const

const claimed = {
  machineId: "machine-studio",
  machineName: "Claude",
  sessionId: "agent-7",
  botId: "bot-1",
  clientId: "client-1"
}

const startMachine = async () => {
  const { services } = await makeServices("server-connected-agents")
  const tickets = makeFleetTickets()
  const calls: Array<{ origin: GatewayOrigin; path: string; ticketed: boolean }> = []
  const server = await startWithApp({
    ...services,
    fleetTickets: tickets,
    machines: {
      list: () => Promise.resolve([]),
      resolve: () => undefined,
      invoke: () => Promise.reject(new Error("unused")),
      machineIdOf: () => claimed.machineId,
      isGone: () => false
    },
    mcp: {
      ...services.mcp,
      invokeRemoteGatewayCall: async (origin, path, _args, options) => {
        calls.push({ origin, path, ticketed: options?.callerAgentTicket !== undefined })
        return { ok: true }
      }
    }
  })
  const send = (path: string, origin: unknown = claimed) =>
    withTicket(tickets.callers, connectedAgent, (ticket) =>
      postInvoke(server.url, { path, args: {}, origin }, { "x-codevisor-fleet-caller": ticket })
    )
  return { calls, send }
}

describe("calls from a connected agent", () => {
  it("run as the connected agent, an MCP client outside Codevisor, whatever origin it claims", async () => {
    const machine = await startMachine()

    expect(await machine.send("codevisor.agents.list")).toEqual({
      status: 200,
      body: { result: { ok: true } }
    })
    expect(machine.calls).toEqual([
      {
        origin: {
          machineId: connectedAgent.deviceId,
          machineName: "Claude",
          sessionId: "external:connected-agent:grant-1"
        },
        path: "codevisor.agents.list",
        ticketed: false
      }
    ])
  })

  it("never reach the machine-to-machine fleet paths", async () => {
    const machine = await startMachine()

    expect(await machine.send(FLEET_UPLOAD_FILES_PATH)).toEqual({
      status: 403,
      body: { error: { message: "Connected agents can only call tools" } }
    })
    expect(machine.calls).toEqual([])
  })

  it("get a readable name when they claim none", async () => {
    const machine = await startMachine()

    await machine.send("codevisor.agents.list", { machineId: "x", machineName: "   " })
    expect(machine.calls[0]?.origin.machineName).toBe("A connected agent")
  })
})
