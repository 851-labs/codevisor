import type { CloudMachinePresence, MachineCallOrigin, MachineSummary } from "@codevisor/api"
import { CodeExecutionToolError } from "@codevisor/automation/code-execution"
import { GatewayChannelError, type GatewayExchange } from "@codevisor/cloud-client"

export interface FleetCloud {
  readonly machines: () => ReadonlyArray<CloudMachinePresence> | undefined
  readonly request: (
    deviceId: string,
    body: string,
    signal?: AbortSignal
  ) => Promise<GatewayExchange>
}

export interface FleetPeer {
  readonly id: string
  readonly name: string
  readonly presence: CloudMachinePresence
}

export interface FleetOptions {
  readonly cloud: FleetCloud
  readonly now: () => number
  readonly isSelf: (presence: CloudMachinePresence) => boolean
}

export interface Fleet {
  readonly peers: () => ReadonlyArray<FleetPeer>
  readonly byId: (machine: string) => FleetPeer | undefined
  readonly byName: (machine: string) => FleetPeer | undefined
  readonly summaries: () => ReadonlyArray<MachineSummary>
  readonly invoke: (
    peer: FleetPeer,
    path: string,
    args: unknown,
    origin: MachineCallOrigin,
    signal?: AbortSignal
  ) => Promise<unknown>
}

export const fleetToolError = (
  message: string,
  code?: string,
  details?: Record<string, unknown>
): CodeExecutionToolError =>
  new CodeExecutionToolError(message, {
    ...(code === undefined ? {} : { code }),
    ...(details === undefined ? {} : { details })
  })

export const machineUnavailable = (
  target: { readonly id: string; readonly name: string },
  phase: "before-send" | "in-flight",
  message: string,
  lastSeen: string | undefined
): CodeExecutionToolError =>
  fleetToolError(message, "machine_unavailable", {
    machineId: target.id,
    name: target.name,
    lastSeen: lastSeen ?? null,
    phase
  })

export const relativeAge = (iso: string, now: number): string => {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (seconds < 60) return "just now"
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export class PeerAnswerError extends CodeExecutionToolError {
  constructor(
    message: string,
    options: ConstructorParameters<typeof CodeExecutionToolError>[1],
    readonly status: number
  ) {
    super(message, options)
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

const summarize = (peer: FleetPeer): MachineSummary => ({
  id: peer.id,
  name: peer.name,
  ...(peer.presence.os === undefined ? {} : { os: peer.presence.os }),
  online: peer.presence.online,
  lastSeen: peer.presence.lastSeenAt,
  isCurrent: false,
  ...(peer.presence.addedBy === undefined ? {} : { addedBy: peer.presence.addedBy.name }),
  ...(peer.presence.ephemeral === undefined ? {} : { ephemeral: peer.presence.ephemeral })
})

const interpretPeerAnswer = (peer: FleetPeer, answer: GatewayExchange): unknown => {
  const parsed = parseJson(answer.body)
  if (answer.status >= 200 && answer.status < 300 && isRecord(parsed) && "result" in parsed) {
    return parsed.result
  }
  if (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === "string") {
    const { code, details } = parsed.error
    throw new PeerAnswerError(
      parsed.error.message,
      {
        ...(typeof code === "string" ? { code } : {}),
        ...(isRecord(details) ? { details } : {})
      },
      answer.status
    )
  }
  const detail = isRecord(parsed) && typeof parsed.error === "string" ? `: ${parsed.error}` : ""
  throw new PeerAnswerError(
    `${peer.name} answered HTTP ${answer.status}${detail}`,
    {},
    answer.status
  )
}

type PathMiss = "unreachable" | "unsupported"

export const makeFleet = (options: FleetOptions): Fleet => {
  const { cloud, now } = options

  const peers = (): ReadonlyArray<FleetPeer> => {
    const byId = new Map<string, FleetPeer>()
    for (const presence of cloud.machines() ?? []) {
      if (options.isSelf(presence)) continue
      const id = presence.serverId ?? `cloud:${presence.deviceId}`
      if (byId.get(id)?.presence.online && !presence.online) continue
      byId.set(id, { id, name: presence.name, presence })
    }
    return [...byId.values()]
  }

  const viaCloud = async (
    peer: FleetPeer,
    body: string,
    signal: AbortSignal | undefined
  ): Promise<GatewayExchange | PathMiss> => {
    try {
      return await cloud.request(peer.presence.deviceId, body, signal)
    } catch (cause) {
      if (!(cause instanceof GatewayChannelError)) throw cause
      if (cause.phase === "in-flight") {
        throw machineUnavailable(
          peer,
          "in-flight",
          `Lost connection to ${peer.name} mid-call; the tool may or may not have completed`,
          peer.presence.lastSeenAt
        )
      }
      return cause.closeReason === "unsupported" ? "unsupported" : "unreachable"
    }
  }

  return {
    peers,
    byId: (machine) => peers().find((peer) => peer.id === machine),
    byName: (machine) => {
      const lowered = machine.toLowerCase()
      return peers().find((peer) => peer.name.toLowerCase() === lowered)
    },
    summaries: () => peers().map(summarize),
    invoke: async (peer, path, args, origin, signal) => {
      const answer = await viaCloud(peer, JSON.stringify({ path, args, origin }), signal)
      if (typeof answer !== "string") return interpretPeerAnswer(peer, answer)
      const lastSeen = peer.presence.lastSeenAt
      if (answer === "unsupported") {
        throw machineUnavailable(
          peer,
          "before-send",
          `${peer.name} runs a Codevisor version that can't take calls from other machines; update it`,
          lastSeen
        )
      }
      throw machineUnavailable(
        peer,
        "before-send",
        `${peer.name} is offline (last seen ${relativeAge(lastSeen, now())})`,
        lastSeen
      )
    }
  }
}
