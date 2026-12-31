import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { makeAttachmentStore, makeDatabase, type CodevisorDatabaseService } from "@codevisor/db"
import { makeGitHosts } from "@codevisor/git-hosts"
import { HttpFailure } from "@codevisor/machine-routes"
import { skillEntries } from "@codevisor/mcp/gateway-core"
import type {
  ManagedMachine,
  ManagedRoutes,
  ServeManagedMachine
} from "@codevisor/runner/standalone"
import { makeSkillStore } from "@codevisor/skills"
import { makeBlobStore } from "@codevisor/sync"
import { Effect } from "effect"

import { inboxFrameHandler, makeCloudInbox } from "./infra/cloud-inbox.js"
import { gatewayLoopback } from "./infra/cloud-proxy-handlers.js"
import { makeFleetTickets } from "./infra/fleet-tickets.js"
import { makeLinkPreviewStore } from "./infra/link-previews.js"
import { makeMachineLink } from "./infra/machine-link.js"
import { makeMachineStatsSampler } from "./infra/machine-stats.js"
import { makeRemoteWorkServices } from "./infra/remote-work.js"
import { makeUsageLimitsCache, makeUsageLimitsFileStore } from "./infra/usage-limits-cache.js"
import { makeManagedPlugins } from "./machine-plugins.js"
import { managedFeedGate } from "./managed-feed-gate.js"
import { makeManagedPluginSync } from "./managed-plugins-sync.js"
import { managedSandboxes } from "./managed-sandboxes.js"
import { managedNavigation, syncManagedWorkspace } from "./managed-workspace.js"
import {
  defaultServerConfig,
  startCodevisorServer,
  swallowError,
  type CloudServerControl
} from "./server.js"

export const serveManagedMachine: ServeManagedMachine = async (host) => {
  const db = await Effect.runPromise(
    makeDatabase({
      filename: join(host.dataDir, "machine.sqlite"),
      serverId: host.machine.id
    })
  )
  try {
    if (host.project) {
      await syncManagedWorkspace(db, {
        projects: [host.project],
        sessions: [],
        panes: [],
        checkouts: [],
        workspaces: [],
        eventCursor: 0
      })
    }
    return await serve(host, db)
  } catch (cause) {
    await Effect.runPromise(db.close)
    throw cause
  }
}

const serve = async (
  host: ManagedMachine,
  db: CodevisorDatabaseService
): Promise<ManagedRoutes> => {
  const { machine, dataDir, services, sessions } = host
  const cloud = managedCloud(host)
  const self = { id: machine.id, name: () => machine.name, os: process.platform }
  const machines = makeMachineLink({
    self,
    cloud: { ...host.fleet, deviceId: cloud.deviceId },
    now: Date.now
  })
  const inbox = makeCloudInbox()
  const skills = makeSkillStore({ dir: join(dataDir, "skills") })
  const plugins = makeManagedPlugins({ db, machine, dataDir, cloud, machines, inbox, skills })
  const sync = makeManagedPluginSync({
    db,
    serverId: machine.id,
    sandboxId: host.sandboxId,
    request: host.request,
    ...plugins
  })
  const fleetTickets = makeFleetTickets()
  let refreshing: Promise<void> | undefined
  const refresh = () => {
    refreshing ??= sync.refresh().finally(() => {
      refreshing = undefined
    })
    return refreshing
  }
  await refresh().catch(() => console.warn("Unable to restore sandbox plugins at startup"))
  const server = await Effect.runPromise(
    startCodevisorServer(
      {
        db,
        agents: services.runtime,
        files: services.files,
        checkouts: services.checkouts,
        terminal: services.terminals,
        attachments: makeAttachmentStore(dataDir),
        gitHosts: makeGitHosts({ toolsDir: join(dataDir, "tools") }),
        syncBlobs: makeBlobStore(join(dataDir, "sync-blobs")),
        machineStats: makeMachineStatsSampler(),
        sessionCwd: host.cwd,
        cloudSessions: {
          ...sessions,
          request: async (request, response, url) => {
            if (host.project && request.method !== "GET" && cloudOwned(url.pathname))
              throw new HttpFailure(
                403,
                "Manage this sandbox's configuration through Codevisor Cloud"
              )
            if (url.pathname === "/v1/info" || url.pathname === "/v1/health") return false
            if (await sessions.request(request, response, url)) return true
            if (request.method === "GET" && needsPluginEnvironment(url.pathname)) await refresh()
            if (needsWorkspace(url.pathname)) await host.refresh()
            return false
          }
        },
        notifyCloudChat: host.notifyChat,
        machines,
        fleetTickets,
        skills,
        ...plugins,
        ...makeRemoteWorkServices(dataDir, machines, (env) => env, self, services.files),
        sandboxes: managedSandboxes(host.request, host),
        linkPreviews: makeLinkPreviewStore({ dir: join(dataDir, "link-previews") }),
        usageLimits: makeUsageLimitsCache({
          store: makeUsageLimitsFileStore(join(dataDir, "usage-limits.json"))
        })
      },
      defaultServerConfig({
        bootId: randomUUID(),
        id: machine.id,
        name: machine.name,
        kind: "remote",
        version: await version(dataDir),
        port: 0,
        directPathEnabled: false,
        workspaceGit: true,
        signInsFromCloud: true,
        cloud
      })
    )
  )
  const answerMachineCall = gatewayLoopback(server.url, fleetTickets.callers)
  return {
    baseUrl: server.url,
    feed: managedFeedGate(db, refresh),
    answerMachineCall: async (body, signal, peer) => {
      await host.refresh().catch(swallowError)
      return answerMachineCall(body, signal, peer)
    },
    projectNavigation: (snapshot) => managedNavigation(db, snapshot),
    connected: refresh,
    localPlugin: async (sessionId, name, catalogId) => {
      await refresh()
      const records = await plugins.mcp.resolved(host.project?.id, sessionId)
      const matches = records.filter(
        (record) =>
          record.enabled &&
          record.name === name &&
          record.catalogId === catalogId &&
          record.transport === "stdio"
      )
      const [installed] = matches
      if (!installed || matches.length !== 1)
        throw new HttpFailure(404, "Plugin unavailable on this sandbox")
      const origin = { sessionId, machineId: machine.id, machineName: machine.name }
      return {
        tools: await plugins.mcp.tools(installed.id, "model"),
        call: (tool, args, signal) =>
          plugins.mcp.invokeRemoteGatewayCall(
            origin,
            installed.id + "." + tool,
            args,
            signal ? { signal } : {}
          )
      }
    },
    skills: () => skillEntries([], { enabledIds: new Set() }, skills),
    receive: inboxFrameHandler(inbox, host.secretKey, host.ack),
    close: async () => {
      try {
        await sync.close()
        await Effect.runPromise(server.close)
      } finally {
        await Effect.runPromise(db.close)
      }
    }
  }
}

const cloudOwned = (path: string) =>
  /^\/v1\/(sync|mcps|native-mcps|feature-flags)(\/|$)/.test(path) ||
  /^\/v1\/plugins\/(catalog\/[^/]+\/(install|sign-in)|[^/]+\/accounts|oauth)(\/|$)/.test(path)

const needsPluginEnvironment = (path: string) =>
  path === "/v1/mcps" ||
  (path !== "/v1/mcps/codevisor/tools" && /^\/v1\/mcps\/[^/]+\/tools$/.test(path)) ||
  /^\/v1\/plugins\/(search|describe\/[^/]+|catalog\/[^/]+\/sign-in)$/.test(path) ||
  /^\/v1\/plugins\/[^/]+\/accounts(\/|$)/.test(path)

const needsWorkspace = (path: string) =>
  /^\/v1\/(workspaces|workspace-snapshot|workspace-panes|agents|terminals|feed\/posts|feed\/people)(\/|$)/.test(
    path
  )

const fixedRegistration = async (): Promise<never> => {
  throw new HttpFailure(409, "Cloud manages this sandbox's registration")
}

const managedCloud = (host: ManagedMachine): CloudServerControl => {
  return {
    deviceId: () => host.machine.id,
    state: host.state,
    serverUrl: () => host.serverUrl,
    machineName: () => host.machine.name,
    managedBy: () => "external",
    connect: fixedRegistration,
    disconnect: fixedRegistration,
    machines: host.fleet.machines,
    requestGateway: host.fleet.request,
    machineRequest: host.request
  }
}

const version = async (dataDir: string) => {
  const installed = await readFile(join(dataDir, "../runner/VERSION"), "utf8").catch(
    () => undefined
  )
  return installed?.trim() || "development"
}
