import { Sandbox } from "@codevisor/api"
import { Schema } from "effect"

import type { CloudSandboxClient } from "./cloud-sandbox-client.js"
import { startArguments, startedIds } from "./sandbox-agent-start.js"
import type { SandboxDeps } from "./sandboxes.js"

export interface CloudSandboxAgentsDeps {
  readonly cloud: Pick<CloudSandboxClient, "request">
  readonly remoteTools: SandboxDeps["remoteTools"]
  readonly serverId: string
  readonly changed: () => void
  readonly log: (line: string) => void
}

export interface CloudSandboxAgents {
  readonly startWaiting: () => Promise<void>
  readonly startWhenReady: (sandboxId: string) => void
}

const WAIT_MS = 50_000
const WAITS = 36

const decodeSandboxes = Schema.decodeUnknownOption(Schema.Array(Sandbox))
const decodeSandbox = Schema.decodeUnknownOption(
  Schema.Struct({ ...Sandbox.fields, timedOut: Schema.optional(Schema.Boolean) })
)

export const makeCloudSandboxAgents = (deps: CloudSandboxAgentsDeps): CloudSandboxAgents => {
  const starting = new Set<string>()

  const waitsHere = (sandbox: Sandbox): boolean =>
    sandbox.state === "ready" &&
    sandbox.agentId === undefined &&
    sandbox.agent?.createdByAgentMachineId === deps.serverId

  const start = async (sandbox: Sandbox): Promise<void> => {
    const { agent, machineId, remoteProjectId } = sandbox
    if (agent === undefined || machineId === undefined || remoteProjectId === undefined) return
    if (starting.has(sandbox.id)) return
    starting.add(sandbox.id)
    try {
      const started = await deps.remoteTools.call(
        machineId,
        "codevisor.agents.start",
        startArguments(agent, remoteProjectId),
        agent.createdByAgentId
      )
      const ids = startedIds(started)
      await deps.cloud.request(
        "POST",
        `/api/sandboxes/${encodeURIComponent(sandbox.id)}/agent`,
        ids
      )
    } catch (cause) {
      deps.log(`Starting ${agent.title} on ${sandbox.name} failed: ${messageOf(cause)}`)
    } finally {
      starting.delete(sandbox.id)
      deps.changed()
    }
  }

  const startWaiting = async (): Promise<void> => {
    const listed = decodeSandboxes(await deps.cloud.request("GET", "/api/sandboxes"))
    if (listed._tag === "None") return
    for (const sandbox of listed.value) if (waitsHere(sandbox)) await start(sandbox)
  }

  const startWhenReady = (sandboxId: string): void => {
    const path = `/api/sandboxes/${encodeURIComponent(sandboxId)}/wait`
    const follow = async () => {
      deps.changed()
      for (let attempt = 0; attempt < WAITS; attempt += 1) {
        const waited = decodeSandbox(await deps.cloud.request("POST", path, { timeoutMs: WAIT_MS }))
        deps.changed()
        if (waited._tag === "None") return
        if (waited.value.state === "failed" || waited.value.state === "archived") return
        if (waited.value.state === "ready") {
          if (waitsHere(waited.value)) await start(waited.value)
          return
        }
      }
    }
    void follow().catch((cause: unknown) => {
      deps.log(`Following sandbox ${sandboxId} failed: ${messageOf(cause)}`)
    })
  }

  return { startWaiting, startWhenReady }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
