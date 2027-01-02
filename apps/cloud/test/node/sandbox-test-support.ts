import type { CloudMachinePresence, SandboxAgentStart } from "@codevisor/api"
import type { CloudDatabase } from "@codevisor/cloud-db"
import { user } from "@codevisor/cloud-db/schema"
import {
  makeFakeSandboxProvider,
  type ExecRequest,
  type ExecResult,
  type FakeProviderOptions,
  type FakeSandboxProvider,
  type SandboxAdapter
} from "@codevisor/sandboxes/core"

import { catalog } from "../../src/sandboxes/catalog.ts"
import { machineEnvironment } from "../../src/sandboxes/environment.ts"
import { CLOUD_INVITER } from "../../src/sandboxes/invites.ts"
import type { ManagerDeps } from "../../src/sandboxes/manager-deps.ts"
import { sandboxManager, type SandboxManager } from "../../src/sandboxes/manager.ts"
import { isStanding, sandboxRecords } from "../../src/sandboxes/records.ts"
import { field } from "../../src/sandboxes/sandbox-reach.ts"
import { parseMasterKeys, secretBox } from "../../src/sandboxes/secret-box.ts"
import type { SandboxServices } from "../../src/sandboxes/services.ts"
import { sandboxStore } from "../../src/sandboxes/store.ts"
import { freshDatabase } from "./node-database.ts"

export interface SandboxServerCall {
  readonly method: string
  readonly path: string
  readonly body: unknown
}

export interface ListedAgent {
  readonly updatedAt: string
  readonly state: string
  readonly agentId?: string
  readonly workspaceId?: string
  readonly archived?: true
}

export interface FakeSandboxWorld {
  readonly db: CloudDatabase
  readonly deps: ManagerDeps
  readonly manager: SandboxManager
  readonly provider: FakeSandboxProvider
  readonly calls: Array<SandboxServerCall>
  readonly presences: Array<CloudMachinePresence>
  readonly redeemed: Map<string, string>
  readonly removed: Array<string>
  readonly settled: () => Promise<void>
  workspaces: Array<{
    readonly id: string
    readonly isArchived: boolean
    readonly labels?: Readonly<Record<string, string>>
  }>
  archiveStores: boolean
  joiningDevice: string
  agents: Array<ListedAgent>
  panes: Array<{ readonly workspaceId: string; readonly resourceKind?: string }>
  saved: { readonly chats: number; readonly work: boolean }
  harnessAuth: Array<string>
  runningCommands: number
  lastWorkedAt?: string | null
}

const ok = (stdout = ""): ExecResult => ({ exitCode: 0, stdout, stderr: "" })
const tool = (value: unknown) =>
  ok(JSON.stringify({ result: { content: [{ type: "text", text: JSON.stringify(value) }] } }))

export const fakeSandboxWorld = async (
  pauses: "in-place" | "snapshot" = "in-place",
  { id = "daytona", platform = "linux" }: Pick<FakeProviderOptions, "id" | "platform"> = {}
): Promise<FakeSandboxWorld> => {
  const { connection } = await freshDatabase()
  const userId = crypto.randomUUID()
  await connection.db
    .insert(user)
    .values({ id: userId, name: "Sandbox Tester", email: `${userId}@example.test` })
  let now = Date.parse("2026-12-07T12:00:00.000Z")
  const store = sandboxStore(
    connection.db,
    secretBox(parseMasterKeys(`1:${Buffer.alloc(32, 7).toString("base64url")}`)),
    () => now
  )
  const pending: Array<Promise<unknown>> = []
  const calls: Array<SandboxServerCall> = []
  const presences: Array<CloudMachinePresence> = [
    {
      deviceId: "mac-1",
      name: "Mac",
      publicKey: "mac-public-key",
      online: false,
      lastSeenAt: new Date(0).toISOString()
    }
  ]
  const removed: Array<string> = []
  const redeemed = new Map<string, string>()
  let invitedSandboxId: string | undefined
  const world: Pick<
    FakeSandboxWorld,
    | "runningCommands"
    | "lastWorkedAt"
    | "archiveStores"
    | "saved"
    | "harnessAuth"
    | "workspaces"
    | "joiningDevice"
    | "agents"
    | "panes"
  > = {
    joiningDevice: "sandbox-device",
    runningCommands: 0,
    agents: [],
    panes: [],
    workspaces: [],
    archiveStores: true,
    saved: { chats: 2, work: true },
    harnessAuth: []
  }

  const serve = async (request: ExecRequest): Promise<ExecResult> => {
    if (
      request.script.includes("auth login --invite") ||
      request.script.includes("--provision") ||
      request.script.includes("/v1/cloud/connect")
    ) {
      if (invitedSandboxId !== undefined) redeemed.set(invitedSandboxId, world.joiningDevice)
      presences.push({
        deviceId: world.joiningDevice,
        name: request.script.match(/--name '([^']+)'/)?.[1] ?? "?",
        publicKey: "sandbox-public-key",
        online: true,
        lastSeenAt: new Date(now).toISOString(),
        serverId: "sandbox-server",
        addedBy: CLOUD_INVITER,
        ephemeral: { provider: id, ownerDeviceId: "codevisor-cloud" }
      })
      return ok("installed")
    }
    if (request.shell === "powershell" && request.stdin?.startsWith("[")) {
      return ok(JSON.stringify({ failedSteps: [], reply: '{"missingBlobs":[]}' }))
    }
    if (request.stdin?.startsWith("[")) {
      const batch: ReadonlyArray<SandboxServerCall> = JSON.parse(request.stdin)
      let reply = ""
      for (const call of batch) {
        calls.push(call)
        const response = await answer(call.method, call.path, call.body)
        if (response.exitCode !== 0) return response
        reply = response.stdout
      }
      return ok(JSON.stringify({ failedSteps: [], reply }))
    }
    const detached = /-X '\\''([A-Z]+)'\\''.*http:\/\/127\.0\.0\.1:49361([^']*)'/.exec(
      request.script
    )
    if (detached !== null) {
      const [, method = "", path = ""] = detached
      const body: unknown = JSON.parse(request.stdin ?? "{}")
      calls.push({ method, path, body })
      const { exitCode, stdout, stderr } = await answer(method, path, body)
      return { exitCode: 0, stdout: `${exitCode}\n${stdout}`, stderr }
    }
    const encodedArgs = /\$arguments = .*FromBase64String\('([^']+)'/.exec(request.script)?.[1]
    const windowsArgs = Buffer.from(encodedArgs ?? "", "base64").toString("utf8")
    const target =
      /--request ([A-Z]+).*--url "http:\/\/127\.0\.0\.1:49361([^"]*)"/.exec(windowsArgs) ??
      /-X '([A-Z]+)'.*'http:\/\/127\.0\.0\.1:49361([^']*)'/.exec(request.script)
    if (target === null) return ok()
    const [, method = "", path = ""] = target
    const body: unknown = method === "GET" ? undefined : JSON.parse(request.stdin ?? "{}")
    calls.push({ method, path, body })
    return answer(method, path, body)
  }
  const answer = async (method: string, path: string, body: unknown): Promise<ExecResult> => {
    if (path === "/v1/projects/from-git?background=1")
      return ok(JSON.stringify({ cloneId: "clone" }))
    if (path === "/v1/projects/from-git/clone") return ok(JSON.stringify({ id: "remote-project" }))
    if (path === "/v1/workspaces") return ok(JSON.stringify(world.workspaces))
    if (path === "/v1/workspace-snapshot")
      return ok(JSON.stringify({ workspaces: world.workspaces, panes: world.panes }))
    if (path === "/v1/agents" && method === "GET")
      return ok(JSON.stringify({ items: world.agents }))
    if (path === "/v1/harnesses") {
      const state = world.harnessAuth.shift()
      const auth = state === undefined ? {} : { auth: { state } }
      return ok(JSON.stringify([{ id: "codex", readiness: { state: "ready" }, ...auth }]))
    }
    if (path === "/v1/restart/drain")
      return ok(JSON.stringify({ state: method === "GET" ? "drained" : "draining" }))
    if (path === "/v1/sync/skills/reconcile") return ok(JSON.stringify({ missingBlobs: [] }))
    if (path === "/v1/sandbox-archive") {
      if (!world.archiveStores)
        return { exitCode: 22, stdout: JSON.stringify({ error: "disk full" }), stderr: "" }
      if (field(body, "checkpoint") === true && world.saved.chats === 0) {
        return ok(JSON.stringify(world.saved))
      }
      const sandboxId = String(field(body, "sandboxId"))
      await store.putArchive(userId, sandboxId, "sealed-for-your-machines")
      return ok(JSON.stringify(world.saved))
    }
    if (path === "/v1/agents")
      return ok(JSON.stringify({ agentId: "agent-1", workspaceId: "WS-1" }))
    if (path === "/v1/sandbox-restore")
      return ok(JSON.stringify({ workspaceId: "ws-1", chats: true, work: true }))
    if (path !== "/v1/gateway/invoke") return ok("{}")
    const toolPath = field(body, "path")
    if (toolPath === "codevisor.projects.create_scratch") return tool({ projectId: "scratch" })
    if (toolPath === "codevisor.agents.list") return tool({ items: world.agents })
    if (toolPath === "codevisor.shell.activity")
      return tool({ running: world.runningCommands, lastWorkedAt: world.lastWorkedAt })
    return tool({})
  }

  const provider = makeFakeSandboxProvider({
    id,
    platform,
    pauses,
    onExec: (_id, request) => serve(request)
  })
  const adapter: SandboxAdapter = { definition: provider.definition, connect: () => provider }
  const services: SandboxServices = {
    store,
    runtime: {
      adapters: [adapter],
      detach: (work) => pending.push(work),
      clock: {
        now: () => now,
        sleep: (ms) => {
          now += ms
          return Promise.resolve()
        }
      },
      newId: () => crypto.randomUUID()
    },
    adapter: (providerId) => (providerId === id ? adapter : undefined)
  }
  const records = sandboxRecords(store, userId)
  let manager: SandboxManager | undefined
  const deps: ManagerDeps = {
    services,
    userId,
    records,
    catalog: catalog({
      services,
      userId,
      sandboxesUsing: async (accountId) =>
        (await records.list()).filter(
          (sandbox) => sandbox.accountId === accountId && isStanding(sandbox)
        ).length,
      retireSandboxes: async () => undefined,
      accountReplaced: async (accountId) => manager?.retryDeletions(accountId)
    }),
    environment: machineEnvironment(store, userId),
    account: {
      presences: () => Promise.resolve([...presences]),
      invite: (_provider, sandboxId) => {
        invitedSandboxId = sandboxId
        return Promise.resolve("cvi1.aW52aXRl.invite-token-that-is-long-enough")
      },
      redeemedDevices: (sandboxIds) =>
        Promise.resolve(
          new Map([...redeemed].filter(([sandboxId]) => sandboxIds.includes(sandboxId)))
        ),
      remove: (deviceId) => {
        removed.push(deviceId)
        return Promise.resolve()
      }
    },
    bootstrap: {},
    log: (sandboxId, lines) => store.appendLog(userId, sandboxId, lines)
  }
  manager = sandboxManager(deps)
  return Object.assign(world, {
    db: connection.db,
    deps,
    manager,
    provider,
    calls,
    presences,
    redeemed,
    removed,
    settled: async () => {
      while (pending.length > 0) await Promise.allSettled(pending.splice(0))
    }
  })
}

export const readySandbox = async (
  world: FakeSandboxWorld,
  creator: Pick<SandboxAgentStart, "createdByAgentId" | "createdByAgentMachineId"> = {}
) => {
  const account = await world.deps.catalog.createAccount({
    provider: world.provider.definition.id,
    label: "Work",
    values: { apiKey: "dtn_secret" }
  })
  const profile = await world.deps.catalog.createProfile({
    name: "Small",
    provider: world.provider.definition.id,
    accountId: account.id,
    values: { size: "small", pauseAfter: "30" }
  })
  const created = await world.manager.create({
    profileId: profile.id,
    projectId: "project-1",
    projectName: "Hello-World",
    repoUrl: "https://github.com/octocat/Hello-World.git",
    agent: { prompt: "Fix the README", title: "Readme", harness: "codex", ...creator }
  })
  await world.settled()
  return world.deps.records.existing(created.id)
}
