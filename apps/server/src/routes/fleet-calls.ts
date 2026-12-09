import type { IncomingMessage } from "node:http"

import {
  CALLER_AGENT_TICKET_HEADER,
  externalClientSessionKey,
  FLEET_CALLER_HEADER,
  type AgentRef
} from "@codevisor/api"
import type { ChannelPeer } from "@codevisor/cloud-client"
import type { GatewayOrigin } from "@codevisor/mcp"

import { withTicket } from "../infra/fleet-tickets.js"
import { HttpFailure, type CodevisorServerServices } from "../server-context.js"

export interface FleetCall {
  readonly origin: GatewayOrigin
  readonly verified: boolean
  readonly fromConnectedAgent: boolean
}

export const fleetCall = (
  services: CodevisorServerServices,
  request: IncomingMessage,
  claimed: GatewayOrigin
): FleetCall => {
  const caller = services.fleetTickets?.callers.take(headerValue(request, FLEET_CALLER_HEADER))
  if (caller?.kind === "connected-agent") {
    return {
      origin: connectedAgentOrigin(caller, claimed),
      verified: false,
      fromConnectedAgent: true
    }
  }
  return {
    origin: claimed,
    verified: callerMachineId(services, caller) === claimed.machineId,
    fromConnectedAgent: false
  }
}

export const invokeForFleet = (
  services: CodevisorServerServices,
  call: FleetCall,
  invoke: (callerAgentTicket: string | undefined) => Promise<unknown>
): Promise<unknown> => {
  const caller = verifiedCallerAgent(call)
  const callerAgents = services.fleetTickets?.callerAgents
  if (caller === undefined || callerAgents === undefined) return invoke(undefined)
  return withTicket(callerAgents, caller, invoke)
}

export const remoteCallerAgent = (
  services: CodevisorServerServices,
  request: IncomingMessage
): AgentRef | undefined =>
  services.fleetTickets?.callerAgents.take(headerValue(request, CALLER_AGENT_TICKET_HEADER))

export const assertAgentVerified = (
  serverId: string,
  claimed: Partial<AgentRef>,
  verified: AgentRef | undefined
): void => {
  if (claimed.agentId === undefined) return
  if (claimed.machineId === undefined || claimed.machineId === serverId) return
  if (sameAgent(verified, claimed)) return
  throw new HttpFailure(403, "Only the machine an agent runs on can act on its behalf")
}

const sameAgent = (verified: AgentRef | undefined, claimed: Partial<AgentRef>): boolean =>
  verified !== undefined &&
  verified.agentId === claimed.agentId &&
  verified.machineId === claimed.machineId

const callerMachineId = (
  services: CodevisorServerServices,
  caller: ChannelPeer | undefined
): string | undefined => {
  if (caller === undefined) return undefined
  return services.machines?.machineIdOf(caller)
}

const connectedAgentOrigin = (caller: ChannelPeer, claimed: GatewayOrigin): GatewayOrigin => {
  const deviceId = caller.deviceId ?? CONNECTED_AGENT_FALLBACK_ID
  return {
    machineId: deviceId,
    machineName: connectedAgentName(claimed.machineName),
    sessionId: externalClientSessionKey(deviceId)
  }
}

const CONNECTED_AGENT_FALLBACK_ID = "connected-agent"
const CONNECTED_AGENT_NAME_LIMIT = 80

const connectedAgentName = (claimed: string): string => {
  const name = claimed.trim().slice(0, CONNECTED_AGENT_NAME_LIMIT)
  return name === "" ? "A connected agent" : name
}

const verifiedCallerAgent = (call: FleetCall): AgentRef | undefined => {
  const { origin } = call
  if (!call.verified || origin.sessionId === undefined) return undefined
  return { agentId: origin.sessionId, machineId: origin.machineId }
}

const headerValue = (request: IncomingMessage, name: string): string | undefined => {
  const value = request.headers[name]
  return typeof value === "string" ? value : undefined
}
