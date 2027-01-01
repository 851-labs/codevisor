import type { Sandbox, SandboxAgentStart } from "@codevisor/api"
import type { SandboxRemote } from "@codevisor/sandboxes"

import { FIRST_AGENT_WAIT, waitForAgent } from "./sandbox-agents.js"
import type { SandboxSetupProgress } from "./sandbox-setup-log.js"
import { isoNow, type PlacedWorkspace } from "./sandbox-workspace.js"
import type { SandboxDeps } from "./sandboxes.js"

export const FLEET_SANDBOX_AGENT = "fleet.sandbox_agent"

export type StartedSandboxAgent = Pick<Sandbox, "agentId" | "workspaceId" | "workspaceOpenedAt">

export interface AgentHost {
  readonly name: string
  readonly machineId: string
  readonly agent?: SandboxAgentStart | undefined
}

export const startRequestedAgent = async (
  deps: SandboxDeps,
  remote: SandboxRemote,
  host: AgentHost,
  placed: PlacedWorkspace,
  setup: SandboxSetupProgress
): Promise<StartedSandboxAgent> => {
  const { agent } = host
  if (agent === undefined) return {}

  setup.log(`Waiting for ${agent.harness} to be ready on ${host.name}`)
  await waitForAgent(remote, agent.harness, { ...FIRST_AGENT_WAIT, sleep: deps.clock.sleep })
  const started = await launchAgent(deps, agent, host.machineId, placed.remoteProjectId)
  setup.log(`Started ${agent.title} on ${host.name}`)
  return { ...startedIds(started), workspaceOpenedAt: isoNow(deps) }
}

const launchAgent = (
  deps: SandboxDeps,
  agent: SandboxAgentStart,
  machineId: string,
  projectId: string
) => {
  const creator = agent.createdByAgentMachineId
  if (creator !== undefined && creator !== deps.serverId) {
    return deps.remoteTools.call(creator, FLEET_SANDBOX_AGENT, {
      action: "launch",
      agent,
      machineId,
      projectId
    })
  }
  return deps.remoteTools.call(
    machineId,
    "codevisor.agents.start",
    startArguments(agent, projectId),
    agent.createdByAgentId
  )
}

export const startArguments = (agent: SandboxAgentStart, project: string) => ({
  clientActionId: `sandbox:${project}`,
  prompt: agent.prompt,
  title: agent.title,
  checkout: "project",
  harness: agent.harness,
  project,
  ...(agent.model === undefined ? {} : { model: agent.model }),
  ...(agent.labels === undefined ? {} : { labels: agent.labels }),
  ...(agent.standalone === true ? { standalone: true } : {})
})

export const startedIds = (started: unknown): Pick<Sandbox, "agentId" | "workspaceId"> => {
  const agentId = stringField(started, "agentId")
  if (agentId === undefined) throw new Error("The sandbox didn't say which agent it started")

  const workspaceId = stringField(started, "workspaceId")
  return workspaceId === undefined
    ? { agentId }
    : { agentId, workspaceId: workspaceId.toLowerCase() }
}

const stringField = (value: unknown, key: string): string | undefined => {
  const field = isRecord(value) ? value[key] : undefined
  return typeof field === "string" ? field : undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null
