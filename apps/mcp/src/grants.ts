import {
  AppConnection,
  AppConnectionError,
  type AppTicket,
  type SocketFactory
} from "@codevisor/cloud-client"
import {
  CONNECTED_AGENT_TICKET_PATH,
  ConnectedAgentTicketBody,
  type McpAccessToken
} from "@codevisor/cloud-realtime"
import { makeFleet, type ExecutionJobs, type Fleet } from "@codevisor/mcp/gateway-core"

export const GRANT_IDLE_MS = 15 * 60_000

export interface Grant {
  readonly id: string
  readonly deviceId: string
  readonly clientName: string
}

export interface GrantRuntime {
  readonly grant: Grant
  readonly ready: () => Promise<void>
  readonly revoked: () => boolean
  readonly fleet: Fleet
  readonly cloud: () => CloudAccess
}

export interface CloudAccess {
  readonly url: string
  readonly token: string
}

export interface GrantsOptions {
  readonly cloudUrl: string
  readonly realtimeUrl: string
  readonly socketFactory: SocketFactory
  readonly jobs: ExecutionJobs
  readonly fetch?: typeof fetch
  readonly now?: () => number
}

export interface Grants {
  readonly open: (access: McpAccessToken, token: string) => Promise<GrantRuntime>
  readonly sweep: () => void
  readonly close: () => void
}

interface Entry {
  token: string
  tokenExpiresAtMs: number
  lastUsedAtMs: number
  grant: Grant | undefined
  readonly connection: AppConnection
  readonly fleet: Fleet
}

export const makeGrants = (options: GrantsOptions): Grants => {
  const now = options.now ?? Date.now
  const fetchTicket = options.fetch ?? fetch
  const entries = new Map<string, Entry>()

  const forget = (key: string, entry: Entry): void => {
    if (entries.get(key) === entry) entries.delete(key)
    entry.connection.close()
    if (entry.grant !== undefined) options.jobs.cancelSession(entry.grant.id)
  }

  const ticket = async (entry: Entry): Promise<AppTicket> => {
    const response = await fetchTicket(`${options.cloudUrl}${CONNECTED_AGENT_TICKET_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${entry.token}` }
    }).catch(() => undefined)
    if (response === undefined) {
      throw new AppConnectionError("unreachable", "Codevisor Cloud did not answer")
    }
    if (response.status === 401 || response.status === 403) {
      if (entry.tokenExpiresAtMs <= now()) {
        throw new AppConnectionError(
          "unreachable",
          "this connection's access expired while it was away; call again"
        )
      }
      throw new AppConnectionError("revoked", "access was revoked")
    }
    const body = ConnectedAgentTicketBody.safeParse(await response.json().catch(() => undefined))
    if (!response.ok || !body.success) {
      throw new AppConnectionError("unreachable", `Codevisor Cloud answered ${response.status}`)
    }
    entry.grant = {
      id: body.data.grant.id,
      deviceId: body.data.grant.deviceId,
      clientName: body.data.grant.clientName
    }
    return {
      ticket: body.data.ticket,
      deviceId: body.data.grant.deviceId,
      name: body.data.grant.clientName
    }
  }

  const create = (key: string): Entry => {
    const entry: Entry = {
      token: "",
      tokenExpiresAtMs: 0,
      lastUsedAtMs: now(),
      grant: undefined,
      connection: new AppConnection({
        realtimeUrl: options.realtimeUrl,
        socketFactory: options.socketFactory,
        ticket: () => ticket(entry),
        onRevoked: () => forget(key, entry)
      }),
      fleet: makeFleet({
        cloud: {
          machines: () => entry.connection.knownMachines(),
          request: (deviceId, body, signal) =>
            entry.connection.request(deviceId, body, signal === undefined ? {} : { signal })
        },
        now,
        isSelf: () => false
      })
    }
    entries.set(key, entry)
    return entry
  }

  return {
    open: async (access, token) => {
      const key = `${access.userId}\n${access.clientId}`
      const existing = entries.get(key)
      const entry = existing === undefined || existing.connection.revoked ? create(key) : existing
      if (access.expiresAtMs >= entry.tokenExpiresAtMs) {
        entry.token = token
        entry.tokenExpiresAtMs = access.expiresAtMs
      }
      entry.lastUsedAtMs = now()
      try {
        await entry.connection.machines()
      } catch (cause) {
        if (cause instanceof AppConnectionError && cause.reason === "revoked") forget(key, entry)
        throw cause
      }
      const grant = entry.grant
      /* v8 ignore next */
      if (grant === undefined) throw new AppConnectionError("unreachable", "no grant")
      return {
        grant,
        ready: async () => {
          await entry.connection.machines()
        },
        revoked: () => entry.connection.revoked,
        fleet: entry.fleet,
        cloud: () => ({ url: options.cloudUrl, token: entry.token })
      }
    },
    sweep: () => {
      const cutoff = now() - GRANT_IDLE_MS
      for (const [key, entry] of entries) {
        if (entry.lastUsedAtMs > cutoff) continue
        const grantId = entry.grant?.id
        const busy =
          grantId !== undefined && options.jobs.list(grantId).some((job) => job.state === "running")
        if (!busy) forget(key, entry)
      }
    },
    close: () => {
      for (const [key, entry] of entries) forget(key, entry)
    }
  }
}
