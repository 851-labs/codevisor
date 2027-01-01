import { randomUUID } from "node:crypto"

import { decode, inStartersMode, Sandbox, SandboxesResponse, type Project } from "@codevisor/api"
import { makeFleet } from "@codevisor/mcp/gateway-core"
import type { ManagedMachine } from "@codevisor/runner/standalone"

import { makeCloudSandboxAgents } from "./infra/cloud-sandbox-agents.js"
import type { CloudSandboxClient } from "./infra/cloud-sandbox-client.js"
import type { SandboxCatalogDeps } from "./infra/sandbox-catalog.js"
import { makeSandboxAdapters, makeSandboxConnections } from "./infra/sandbox-connections.js"
import type { SandboxEvents } from "./infra/sandbox-local-workspaces.js"
import { wakeLocalSandbox } from "./infra/sandbox-peers.js"
import type { SandboxSettings } from "./infra/sandbox-settings.js"
import { announceSandboxRecords } from "./infra/sandbox-store.js"
import type { Sandboxes } from "./infra/sandboxes.js"
import type { CloudSandboxes, SandboxesService } from "./routes/sandboxes.js"
import { HttpFailure } from "./server-context.js"
import { field, isRecord, stringField } from "./unknown-values.js"

type RequestCloud = CloudSandboxClient["request"]
type SandboxHost = Pick<ManagedMachine, "machine" | "fleet" | "project" | "starterOf">

const retryPath = /^\/api\/sandboxes\/[^/]+\/retry$/

export const managedSandboxes = (request: RequestCloud, host?: SandboxHost): SandboxesService => {
  const events: SandboxEvents = { publish: () => Promise.resolve() }
  return {
    sandboxes: noLocalSandboxes(),
    catalog: noLocalProviders(host?.machine.id),
    cloud: cloudSandboxes(request, events, host),
    wakeMachine: (machineId) => wakeLocalSandbox(cloudMachines(request), machineId),
    bindEvents: (publish) => {
      events.publish = publish
    }
  }
}

const cloudSandboxes = (
  request: RequestCloud,
  events: SandboxEvents,
  host?: SandboxHost
): CloudSandboxes => {
  const agents = host && sandboxAgents(request, events, host)
  return {
    awaitingHandoff: async () => [],
    restore: (workspaceId, sandboxId) => restoreArchived(request, workspaceId, sandboxId),
    ...(agents && { startAgentWhenReady: agents.startWhenReady }),
    exchange: async (method, path, body) => {
      const [pathname = ""] = path.split("?", 1)
      const status = successStatus(method, pathname)
      const creating = method === "POST" && pathname === "/api/sandboxes"
      if (creating) body = withAssignedProject(body, host?.project)

      const result = await request(method, path, body)
      const retrying = method === "POST" && retryPath.test(pathname)
      if (retrying) agents?.followRetry(result)
      return { status, body: result }
    }
  }
}

const withAssignedProject = (body: unknown, project: Project | undefined): unknown => {
  if (!project?.repoUrl || !isRecord(body)) return body
  if (body.repoUrl !== undefined || body.restoreFrom !== undefined) return body
  if (stringField(body, "projectId")?.toLowerCase() !== project.id.toLowerCase()) return body

  return { projectName: project.name, repoUrl: project.repoUrl, ...body }
}

const successStatus = (method: string, path: string): number => {
  if (method === "GET" || method === "PUT") return 200
  if (method === "DELETE") return path.startsWith("/api/sandboxes/") ? 202 : 204
  if (method === "POST") {
    if (path === "/api/agents") return 202
    if (/^\/api\/sandbox(es|-profiles|-accounts)$/.test(path)) return 201
    if (retryPath.test(path)) return 202
    if (/^\/api\/sandboxes\/[^/]+\/(wake|pause|wait|workspace)$/.test(path)) return 200
  }
  throw new HttpFailure(404, "Unknown sandbox operation")
}

const cloudMachines = (request: RequestCloud) => ({
  list: async () => decode(SandboxesResponse)(await request("GET", "/api/sandboxes")),
  wake: async (id: string) =>
    decode(Sandbox)(await request("POST", `/api/sandboxes/${encodeURIComponent(id)}/wake`, {}))
})

const restoreArchived = async (request: RequestCloud, workspaceId: string, sandboxId: string) => {
  const path = `/api/sandboxes/${encodeURIComponent(sandboxId)}`
  const archived = decode(Sandbox)(await request("GET", path))
  if (archived.state !== "archived" || archived.profileId === undefined) return
  if (archived.workspaceId?.toLowerCase() !== workspaceId.toLowerCase()) return

  await request("POST", "/api/sandboxes", {
    profileId: archived.profileId,
    projectId: archived.projectId,
    restoreFrom: archived.id
  })
}

const sandboxAgents = (
  request: RequestCloud,
  events: SandboxEvents,
  { machine, fleet, starterOf }: SandboxHost
) => {
  const targets = makeFleet({
    cloud: fleet,
    now: Date.now,
    isSelf: (presence) => presence.deviceId === machine.id
  })
  const agents = makeCloudSandboxAgents({
    cloud: { request },
    serverId: machine.id,
    changed: announceSandboxRecords(events),
    log: (line) => console.error(line),
    remoteTools: {
      call: async (machineId, tool, args, sessionId) => {
        const target = targets.byId(machineId)
        if (!target) throw new HttpFailure(503, "The new sandbox is unavailable")

        const starter = sessionId === undefined ? undefined : starterOf?.(sessionId)
        const started = await targets.invoke(target, tool, inStartersMode(tool, args, starter), {
          machineId: machine.id,
          machineName: machine.name,
          ...(sessionId === undefined ? {} : { sessionId })
        })
        return toolAnswer(started)
      }
    }
  })
  return {
    startWhenReady: agents.startWhenReady,
    followRetry: (result: unknown) => {
      const creator = stringField(field(result, "agent"), "createdByAgentMachineId")
      if (creator !== machine.id) return

      const id = stringField(result, "id")
      if (id !== undefined) agents.startWhenReady(id)
    }
  }
}

const toolAnswer = (result: unknown): unknown => {
  const content = field(result, "content")
  if (!Array.isArray(content)) return result
  const text = stringField(content[0], "text")
  if (text === undefined) return result
  return JSON.parse(text) as unknown
}

const noLocalProviders = (serverId = "managed"): SandboxCatalogDeps => {
  const adapters = makeSandboxAdapters([], () => false)
  const settings: SandboxSettings = {
    accounts: async () => [],
    account: async () => undefined,
    profiles: async () => [],
    profile: async () => undefined,
    putAccount: unavailable,
    putProfile: unavailable,
    removeAccount: unavailable,
    removeProfile: unavailable
  }
  return {
    settings,
    adapters,
    connections: makeSandboxConnections(adapters, settings),
    serverId,
    sandboxesUsing: async () => 0,
    retireSandboxes: unavailable,
    newId: randomUUID,
    now: Date.now
  }
}

const noLocalSandboxes = (): Sandboxes => ({
  list: async () => [],
  get: unavailable,
  log: unavailable,
  create: unavailable,
  retry: unavailable,
  chooseHarness: unavailable,
  wait: unavailable,
  restore: unavailable,
  retireProvider: unavailable,
  destroy: unavailable,
  wake: unavailable,
  claimWorkspace: unavailable,
  receive: unavailable,
  watch: unavailable,
  sweep: unavailable,
  settled: async () => undefined
})

const unavailable = async (): Promise<never> => {
  throw new HttpFailure(501, "This machine doesn't host local sandboxes")
}
