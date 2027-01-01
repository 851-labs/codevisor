import { randomUUID } from "node:crypto"

import {
  isCloudHostedSandboxProvider,
  SandboxAgentStart,
  type Bot,
  type CloudMachinePresence,
  type StartAgentRequest,
  type StartedSandboxAgent
} from "@codevisor/api"
import { Option, Schema } from "effect"

import { PeerAnswerError } from "../infra/machine-link.js"
import { AGENT_START, inStartersMode } from "../infra/sandbox-agent-mode.js"
import { FLEET_SANDBOX_AGENT, startArguments } from "../infra/sandbox-agent-start.js"
import { cloudSandboxFor, wakeLocalSandbox } from "../infra/sandbox-peers.js"
import { failureMessage, HttpFailure, run } from "../server-context.js"
import { matchesProject } from "./agent-start-project.js"
import type { StartResult } from "./agent-start-result.js"
import {
  sandboxAgent,
  startAgentOnCloudSandbox,
  type CloudSandboxAgentPlan
} from "./agent-start-sandbox.js"
import type { FleetCall } from "./fleet-calls.js"
import type { RouteContext } from "./route-context.js"
import { setupPublisher } from "./sandbox-creation.js"

const botFor = async (route: RouteContext, sessionId: string): Promise<Bot | undefined> => {
  const bot = await run(route.services.db.findBotOwning({ sessionId }))
  if (bot?.sessionId !== sessionId) return undefined
  if (bot.isArchived) throw new HttpFailure(409, "This bot is archived")
  return bot
}

const selfPresence = (route: RouteContext) => {
  const cloud = route.config.cloud
  return cloud?.machines?.()?.find((peer) => peer.deviceId === cloud.deviceId())
}

const ownerOf = (route: RouteContext, peer: CloudMachinePresence): string => {
  const owner = route.config.cloud
    ?.machines?.()
    ?.find((p) => p.deviceId === peer.ephemeral?.ownerDeviceId)
  if (owner === undefined) throw new HttpFailure(503, "The Mac running this sandbox is unavailable")
  return owner.serverId ?? `cloud:${owner.deviceId}`
}

export const delegateFromSandboxBot = async (
  route: RouteContext,
  request: StartAgentRequest,
  plan: CloudSandboxAgentPlan
): Promise<StartResult | undefined> => {
  if (plan.callerSessionId === undefined || request.sandbox !== undefined) return undefined
  const self = selfPresence(route)
  if (self?.ephemeral === undefined && route.config.signInsFromCloud !== true) return undefined
  const bot = await botFor(route, plan.callerSessionId)
  if (bot === undefined) return undefined
  if (self?.ephemeral === undefined)
    throw new HttpFailure(503, "Waiting for this sandbox to connect")
  if (request.project !== undefined && request.checkout === "none")
    throw new HttpFailure(422, 'Pass either project or checkout: "none", not both')
  if (isCloudHostedSandboxProvider(self.ephemeral.provider)) {
    const cloud = route.services.sandboxes?.cloud
    if (cloud === undefined) throw new HttpFailure(503, "Cloud sandboxes are unavailable")
    const parent = await cloudSandboxFor(cloud, self.deviceId)
    if (!parent?.profileId) throw new HttpFailure(409, "This bot's sandbox profile is unavailable")
    const { checkout: _checkout, ...base } = request
    return startAgentOnCloudSandbox(
      route,
      {
        ...base,
        sandbox: parent.profileId,
        ...(request.project === undefined ? { checkout: "none" as const } : {})
      },
      plan
    )
  }

  const owner = ownerOf(route, self)
  const project = await projectForAgent(route, request)
  const started = await invoke(
    route,
    owner,
    FLEET_SANDBOX_AGENT,
    {
      action: "create",
      workspaceId: bot.workspaceId,
      ...project,
      agent: sandboxAgent(request, plan)
    },
    bot.sessionId
  )
  return { status: 202, body: started }
}

const projectForAgent = async (route: RouteContext, request: StartAgentRequest) => {
  if (request.project === undefined) return { projectId: randomUUID(), projectName: request.title }
  const project = (await run(route.services.db.listProjects)).find((p) =>
    matchesProject(p, request.project)
  )
  if (!project?.repoUrl) throw new HttpFailure(422, "A sandbox needs a project with a Git remote")
  return { projectId: project.id, projectName: project.name, repoUrl: project.repoUrl }
}

const invoke = async (
  route: RouteContext,
  id: string,
  path: string,
  args: unknown,
  sessionId: string
) => {
  const machines = route.services.machines
  if (machines === undefined) throw new HttpFailure(503, "Machines are unavailable")
  try {
    return await machines.invoke(id, path, args, {
      machineId: route.config.id,
      machineName: route.config.name,
      sessionId
    })
  } catch (cause) {
    if (cause instanceof PeerAnswerError) throw new HttpFailure(cause.status, cause.message)
    throw new HttpFailure(503, failureMessage(cause))
  }
}

const Create = Schema.Struct({
  action: Schema.Literal("create"),
  workspaceId: Schema.String,
  projectId: Schema.String,
  projectName: Schema.String,
  repoUrl: Schema.optional(Schema.String),
  agent: SandboxAgentStart
})
const Launch = Schema.Struct({
  action: Schema.Literal("launch"),
  machineId: Schema.String,
  projectId: Schema.String,
  agent: SandboxAgentStart
})
const Wake = Schema.Struct({ action: Schema.Literal("wake"), machineId: Schema.String })
const decodeAction = Schema.decodeUnknownOption(Schema.Union([Create, Launch, Wake]))

export const receiveSandboxAgent = async (route: RouteContext, call: FleetCall, args: unknown) => {
  if (!call.verified) throw new HttpFailure(403, "Only machines on this account can delegate")
  const decoded = decodeAction(args)
  if (Option.isNone(decoded)) throw new HttpFailure(400, "Invalid sandbox agent action")
  const request = decoded.value
  if (request.action === "launch") return launchOnChild(route, call, request)
  const service = route.services.sandboxes?.sandboxes
  if (service === undefined) throw new HttpFailure(501, "Sandboxes are unavailable")
  if (request.action === "wake") {
    await wakeLocalSandbox(service, request.machineId)
    return {}
  }
  const { machineId, sessionId } = call.origin
  const parent = (await service.list()).find(
    (s) => s.machineId === machineId && s.workspaceId === request.workspaceId && s.state === "ready"
  )
  if (!parent?.profileId || !sessionId)
    throw new HttpFailure(409, "This bot's sandbox profile is unavailable")
  const { projectId, projectName, repoUrl, agent } = request
  const child = await service.create(
    {
      projectId,
      projectName,
      repoUrl,
      profileId: parent.profileId,
      name: agent.title,
      agent: { ...agent, createdByAgentId: sessionId, createdByAgentMachineId: machineId }
    },
    setupPublisher(route)
  )
  return {
    sandboxId: child.id,
    profileId: parent.profileId,
    projectId,
    title: agent.title,
    state: child.state
  } satisfies StartedSandboxAgent
}

const launchOnChild = async (route: RouteContext, call: FleetCall, request: typeof Launch.Type) => {
  const { machineId, agent, projectId } = request
  const self = selfPresence(route)
  const child = route.config.cloud
    ?.machines?.()
    ?.find((p) => p.serverId === machineId || `cloud:${p.deviceId}` === machineId)
  const sessionId = agent.createdByAgentId
  if (
    self?.ephemeral === undefined ||
    ownerOf(route, self) !== call.origin.machineId ||
    child?.ephemeral?.ownerDeviceId !== self.ephemeral.ownerDeviceId ||
    child.deviceId === self.deviceId ||
    agent.createdByAgentMachineId !== route.config.id ||
    sessionId === undefined ||
    !(await botFor(route, sessionId))
  ) {
    throw new HttpFailure(403, "Invalid sandbox agent creator or destination")
  }
  const order = startArguments(agent, projectId)
  return invoke(
    route,
    machineId,
    AGENT_START,
    await inStartersMode(route.services.db, AGENT_START, order, sessionId),
    sessionId
  )
}
