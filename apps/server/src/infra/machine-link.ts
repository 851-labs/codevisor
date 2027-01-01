import {
  isConnectedAgentDeviceId,
  type CloudMachinePresence,
  type MachineCallOrigin,
  type MachineSummary
} from "@codevisor/api"
import type { ChannelPeer, GatewayExchange } from "@codevisor/cloud-client"
import {
  fleetToolError,
  machineUnavailable,
  makeFleet,
  type FleetPeer
} from "@codevisor/mcp/gateway-core"

import { startStep } from "./agent-start-timing.js"

export { PeerAnswerError, relativeAge } from "@codevisor/mcp/gateway-core"

export interface MachineLinkCloud {
  readonly deviceId: () => string | undefined
  readonly machines: () => ReadonlyArray<CloudMachinePresence> | undefined
  readonly request: (
    deviceId: string,
    body: string,
    signal?: AbortSignal
  ) => Promise<GatewayExchange>
}

export interface MachineLinkOptions {
  readonly self: { readonly id: string; readonly name: () => string; readonly os: string }
  readonly cloud: MachineLinkCloud
  readonly now: () => number
}

export interface MachineLink {
  readonly list: () => Promise<ReadonlyArray<MachineSummary>>
  readonly resolve: (machine: string) => "self" | ResolvedMachine | undefined
  readonly invoke: (
    machine: string,
    path: string,
    args: unknown,
    origin: MachineCallOrigin,
    signal?: AbortSignal
  ) => Promise<unknown>
  readonly machineIdOf: (caller: ChannelPeer) => string | undefined
  readonly isGone: (machineId: string) => boolean
}

export interface ResolvedMachine {
  readonly id: string
  readonly name: string
  readonly deviceId: string
  readonly isSandbox?: boolean
}

export const makeMachineLink = (options: MachineLinkOptions): MachineLink => {
  const { cloud, self } = options
  const fleet = makeFleet({
    cloud,
    now: options.now,
    isSelf: (presence) => presence.deviceId === cloud.deviceId() || presence.serverId === self.id
  })

  const find = (machine: string): "self" | FleetPeer | undefined => {
    if (machine === self.id) return "self"
    const byId = fleet.byId(machine)
    if (byId !== undefined) return byId
    if (self.name().toLowerCase() === machine.toLowerCase()) return "self"
    return fleet.byName(machine)
  }

  const machineIdOf = (caller: ChannelPeer): string | undefined =>
    fleet
      .peers()
      .find(
        (peer) =>
          peer.presence.deviceId === caller.deviceId && peer.presence.publicKey === caller.publicKey
      )?.id

  return {
    machineIdOf,
    isGone: (machineId) =>
      cloud.machines() !== undefined &&
      machineId !== self.id &&
      !isConnectedAgentDeviceId(machineId) &&
      fleet.byId(machineId) === undefined,
    list: () =>
      Promise.resolve([
        { id: self.id, name: self.name(), os: self.os, online: true, isCurrent: true },
        ...fleet.summaries()
      ]),
    resolve: (machine) => {
      const found = find(machine)
      if (found === undefined || found === "self") return found
      return {
        id: found.id,
        name: found.name,
        deviceId: found.presence.deviceId,
        ...(found.presence.ephemeral === undefined ? {} : { isSandbox: true })
      }
    },
    invoke: async (machine, path, args, origin, signal) => {
      const peer = find(machine)
      if (peer === "self") {
        throw fleetToolError(`${self.name()} is the current machine; call its tools directly`)
      }
      if (peer === undefined) {
        throw machineUnavailable(
          { id: machine, name: machine },
          "before-send",
          `No machine "${machine}" on this account`,
          undefined
        )
      }
      const invoke = () => fleet.invoke(peer, path, args, origin, signal)
      return path === "codevisor.agents.start"
        ? startStep(self.name, "remote call", invoke)
        : invoke()
    }
  }
}
