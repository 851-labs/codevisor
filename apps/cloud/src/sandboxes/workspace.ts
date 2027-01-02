import type { Sandbox } from "@codevisor/api"

import type { StoredSandbox } from "./records.js"
import { field, type SandboxReach } from "./sandbox-reach.js"
import type { SandboxClock } from "./services.js"

export const SANDBOX_WORKSPACE_LABEL = "codevisor-sandbox"

const AGENT_WAIT = { attempts: 150, intervalMs: 2000 }

export interface PlacedWorkspace {
  readonly remoteProjectId: string
  readonly workspaceId?: string
  readonly workspaceOpenedAt?: string
}

export type StartedAgent = Pick<Sandbox, "agentId" | "workspaceId" | "workspaceOpenedAt">

export const placeWorkspace = async (
  reach: SandboxReach,
  sandbox: StoredSandbox,
  cloned: string | undefined,
  newId: () => string,
  isoNow: () => string
): Promise<PlacedWorkspace> => {
  const remoteProjectId =
    cloned ?? idOf(await reach.invoke("codevisor.projects.create_scratch", {}), "projectId")
  if (sandbox.workspaceId !== undefined && (!sandbox.replacingDevice || sandbox.restoreFrom))
    return { remoteProjectId, workspaceId: sandbox.workspaceId }
  if (sandbox.defersWorkspace && !sandbox.workspaceId) return { remoteProjectId }

  const workspaceId = sandbox.workspaceId ?? newId()
  await reach.invoke("codevisor.workspaces.upsert", {
    workspaceId,
    projectId: remoteProjectId,
    name: sandbox.name,
    hasCustomName: false,
    labels: { [SANDBOX_WORKSPACE_LABEL]: sandbox.id }
  })
  return { remoteProjectId, workspaceId, workspaceOpenedAt: isoNow() }
}

export const startRequestedAgent = async (
  reach: SandboxReach,
  sandbox: Sandbox,
  placed: PlacedWorkspace,
  clock: SandboxClock,
  log: (line: string) => Promise<void>,
  beforeLaunch: () => Promise<void>,
  requireWanted: () => Promise<void>
): Promise<StartedAgent> => {
  const { agent } = sandbox
  if (agent === undefined) return {}

  await log(`Waiting for ${agent.harness} to be installed and signed in on ${sandbox.name}`)
  const waitingAt = clock.now()
  await waitForHarness(reach, agent.harness, clock, requireWanted)
  const waited = `Waited ${clock.now() - waitingAt} ms for ${agent.harness}`
  if (agent.createdByAgentMachineId !== undefined) {
    await log(`${waited}. ${agent.title} starts from the machine of the agent that asked for it`)
    return {}
  }
  await beforeLaunch()
  const startingAt = clock.now()
  const started = await reach.request("POST", "/v1/agents", {
    prompt: agent.prompt,
    title: agent.title,
    checkout: "project",
    harness: agent.harness,
    project: placed.remoteProjectId,
    ...(agent.model === undefined ? {} : { model: agent.model }),
    ...(agent.labels === undefined ? {} : { labels: agent.labels }),
    ...(agent.standalone === true ? { standalone: true } : {})
  })
  await log(
    `${waited}. Started ${agent.title} on ${sandbox.name} in ${clock.now() - startingAt} ms`
  )
  const agentId = field(started, "agentId")
  if (typeof agentId !== "string") throw new Error("The sandbox didn't say which agent it started")
  const workspaceId = field(started, "workspaceId")
  return {
    agentId,
    ...(typeof workspaceId === "string" ? { workspaceId: workspaceId.toLowerCase() } : {}),
    workspaceOpenedAt: new Date(clock.now()).toISOString()
  }
}

const waitForHarness = async (
  reach: SandboxReach,
  harnessId: string,
  clock: SandboxClock,
  requireWanted: () => Promise<void>
): Promise<void> => {
  for (let attempt = 1; attempt <= AGENT_WAIT.attempts; attempt += 1) {
    await requireWanted()
    const harnesses = await reach.request("GET", "/v1/harnesses").catch(() => [])
    if (isReady(harnesses, harnessId)) return
    await clock.sleep(AGENT_WAIT.intervalMs)
  }
}

const SIGNED_IN = new Set(["authenticated", "notRequired"])

const isReady = (harnesses: unknown, harnessId: string): boolean =>
  Array.isArray(harnesses) &&
  harnesses.some(
    (harness: unknown) =>
      field(harness, "id") === harnessId &&
      field(field(harness, "readiness"), "state") === "ready" &&
      isSignedIn(field(field(harness, "auth"), "state"))
  )

const isSignedIn = (state: unknown): boolean =>
  state === undefined || (typeof state === "string" && SIGNED_IN.has(state))

const idOf = (value: unknown, namedKey: string): string => {
  const id = field(value, namedKey) ?? field(value, "id")
  if (typeof id !== "string") throw new Error("The sandbox didn't return a project id")
  return id
}
