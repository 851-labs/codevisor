import type {
  SandboxAgentStart,
  SandboxProfile,
  StartAgentRequest,
  StartedSandboxAgent
} from "@codevisor/api"

import { CloudSandboxError } from "../infra/cloud-sandbox-client.js"
import type { SandboxSettings } from "../infra/sandbox-settings.js"
import { HttpFailure, run } from "../server-context.js"
import { matchesProject } from "./agent-start-project.js"
import type { StartResult } from "./agent-start-result.js"
import type { RouteContext } from "./route-context.js"
import { setupPublisher } from "./sandbox-creation.js"

export interface SandboxAgentPlan {
  readonly projectId: string
  readonly harnessId: string
  readonly callerSessionId: string | undefined
  readonly callerModel: string | undefined
}

export const startAgentOnSandbox = async (
  route: RouteContext,
  request: StartAgentRequest & { readonly sandbox: string },
  plan: SandboxAgentPlan
): Promise<StartResult> => {
  const service = route.services.sandboxes
  if (service === undefined) throw new HttpFailure(501, "Sandboxes are unavailable here")

  const profile = await profileNamed(service.catalog.settings, request.sandbox)
  const sandbox = await service.sandboxes.create(
    {
      profileId: profile.id,
      projectId: plan.projectId,
      name: request.title,
      agent: sandboxAgent(request, plan)
    },
    setupPublisher(route)
  )
  const started: StartedSandboxAgent = {
    sandboxId: sandbox.id,
    title: request.title,
    projectId: plan.projectId,
    profileId: profile.id,
    state: sandbox.state
  }
  return { status: 202, body: started }
}

const profileMatching = (
  profiles: ReadonlyArray<SandboxProfile>,
  wanted: string
): SandboxProfile | undefined => {
  const key = wanted.toLowerCase()
  return profiles.find(
    (profile) => profile.id.toLowerCase() === key || profile.name.toLowerCase() === key
  )
}

const profileNamed = async (
  settings: Pick<SandboxSettings, "profiles">,
  wanted: string
): Promise<SandboxProfile> => {
  const profiles = await settings.profiles()
  const found = profileMatching(profiles, wanted)
  if (found !== undefined) return found
  throw new HttpFailure(422, profileHint(wanted, profiles))
}

const profileHint = (wanted: string, profiles: ReadonlyArray<SandboxProfile>): string => {
  if (profiles.length === 0) return "There are no sandbox profiles yet; create one first"
  const names = profiles.map((profile) => `${profile.name} (${profile.id})`).join(", ")
  return `No sandbox profile matches "${wanted}". Profiles: ${names}`
}

export const sandboxAgent = (
  request: StartAgentRequest,
  plan: Omit<SandboxAgentPlan, "projectId">
): SandboxAgentStart => {
  const model = request.model ?? plan.callerModel
  return {
    prompt: request.prompt,
    title: request.title,
    harness: plan.harnessId,
    ...(model === undefined ? {} : { model }),
    ...(request.labels === undefined ? {} : { labels: request.labels }),
    ...(request.standalone === true ? { standalone: true } : {}),
    ...(plan.callerSessionId === undefined ? {} : { createdByAgentId: plan.callerSessionId })
  }
}

export const profileIsInCloud = async (route: RouteContext, wanted: string): Promise<boolean> => {
  const service = route.services.sandboxes
  if (service?.cloud === undefined) return false
  return profileMatching(await service.catalog.settings.profiles(), wanted) === undefined
}

export interface CloudSandboxAgentPlan {
  readonly harnessId: string
  readonly callerSessionId: string | undefined
  readonly callerModel: string | undefined
  readonly callerProjectId: string | undefined
}

export const startAgentOnCloudSandbox = async (
  route: RouteContext,
  request: StartAgentRequest,
  plan: CloudSandboxAgentPlan
): Promise<StartResult> => {
  const cloud = route.services.sandboxes?.cloud
  if (cloud === undefined) throw new HttpFailure(501, "Sandboxes are unavailable here")
  const model = request.model ?? plan.callerModel
  const project = await cloudProject(route, request, plan)
  const answer = await cloud
    .exchange("POST", "/api/agents", {
      prompt: request.prompt,
      title: request.title,
      sandbox: request.sandbox,
      harness: plan.harnessId,
      ...(model === undefined ? {} : { model }),
      ...(request.labels === undefined ? {} : { labels: request.labels }),
      ...(request.standalone === true ? { standalone: true } : {}),
      ...(request.checkout === undefined ? {} : { checkout: request.checkout }),
      ...(plan.callerSessionId === undefined
        ? {}
        : { callerAgentId: plan.callerSessionId, callerAgentMachineId: route.config.id }),
      ...project
    })
    .catch((cause: unknown) => {
      if (cause instanceof CloudSandboxError)
        throw new HttpFailure(cause.status, cause.message, cause.code, cause.details)
      throw cause
    })
  const sandboxId = isRecord(answer.body) ? answer.body["sandboxId"] : undefined
  if (plan.callerSessionId !== undefined && typeof sandboxId === "string") {
    cloud.startAgentWhenReady?.(sandboxId)
  }
  return { status: answer.status, body: answer.body }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const cloudProject = async (
  route: RouteContext,
  request: StartAgentRequest,
  plan: CloudSandboxAgentPlan
): Promise<Partial<Pick<StartAgentRequest, "project" | "callerDefaults">>> => {
  if (request.checkout === "none") return {}
  const wanted = request.project ?? plan.callerProjectId
  if (wanted === undefined) return {}
  const projects = await run(route.services.db.listProjects)
  const found = projects.find((project) => matchesProject(project, wanted))
  if (found?.repoUrl === undefined) return { project: found?.id ?? wanted }
  return {
    project: found.id,
    callerDefaults: {
      harness: plan.harnessId,
      project: { name: found.name, repoUrl: found.repoUrl }
    }
  }
}
