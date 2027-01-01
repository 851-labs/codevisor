import {
  repoIdentityKey,
  StartAgentRequest,
  type AccountProject,
  type CreateSandboxRequest,
  type SandboxAgentStart,
  type SandboxProfile,
  type StartedSandboxAgent
} from "@codevisor/api"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import type { Caller } from "./caller.js"
import { SandboxFailure } from "./errors.js"
import type { ManagerContext } from "./manager-context.js"
import { CLOUD_CREATOR } from "./manager-deps.js"
import {
  openSandboxRequest,
  requireConsent,
  sandboxBody,
  settledSandboxRequest
} from "./settings-routes.js"

export const sandboxAgentRoutes = new Hono<{ Bindings: CloudEnv }>()

sandboxAgentRoutes.post("/api/agents", bodyLimit({ maxSize: 256_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    const request = await sandboxBody(c, StartAgentRequest)
    const sandbox = placedOnSandbox(request)
    const harness = request.harness ?? request.callerDefaults?.harness
    if (harness === undefined) {
      throw new SandboxFailure(422, "Pass harness: a harness id from harnesses.list")
    }
    const creator = await creatorOf(context, caller, request)
    const profile = profileNamed(await context.deps.catalog.profiles(), sandbox)
    const project = projectFor(request, await accountProjects(context))
    const model = request.model
    const created = await context.manager.create(
      {
        profileId: profile.id,
        projectId: project.projectId ?? services.runtime.newId(),
        ...(project.projectName === undefined ? {} : { projectName: project.projectName }),
        ...(project.repoUrl === undefined ? {} : { repoUrl: project.repoUrl }),
        name: request.title,
        agent: {
          prompt: request.prompt,
          title: request.title,
          harness,
          ...(model === undefined ? {} : { model }),
          ...(request.labels === undefined ? {} : { labels: request.labels }),
          ...(request.standalone === true ? { standalone: true } : {}),
          ...creator
        }
      },
      caller.deviceId
    )
    const started: StartedSandboxAgent = {
      sandboxId: created.id,
      title: request.title,
      projectId: created.projectId,
      profileId: profile.id,
      state: created.state
    }
    return c.json(started, 202)
  })
)

const creatorOf = async (
  context: ManagerContext,
  caller: Caller,
  request: StartAgentRequest
): Promise<Pick<SandboxAgentStart, "createdByAgentId" | "createdByAgentMachineId">> => {
  const { callerAgentId, callerAgentMachineId } = request
  if (callerAgentId === undefined || callerAgentMachineId === undefined) return {}
  const own = (await context.deps.account.presences()).find(
    (presence) => presence.deviceId === caller.deviceId
  )
  if (own === undefined || machineIdOf(own) !== callerAgentMachineId) {
    throw new SandboxFailure(403, "Only the machine an agent runs on can start agents for it")
  }
  return { createdByAgentId: callerAgentId, createdByAgentMachineId: callerAgentMachineId }
}

export const machineIdOf = (presence: {
  readonly deviceId: string
  readonly serverId?: string | undefined
}) => presence.serverId ?? `cloud:${presence.deviceId}`

const placedOnSandbox = (request: StartAgentRequest): string => {
  if (request.sandbox === undefined) {
    throw new SandboxFailure(
      422,
      "None of your machines is online, so agents can only start on a new sandbox: pass sandbox (a sandbox profile id or name from sandboxes.profiles_list())"
    )
  }
  if (request.checkout !== undefined && request.checkout !== "none") {
    throw new SandboxFailure(
      422,
      'With sandbox, leave out checkout to work in a fresh clone of the project there, or pass checkout: "none" for an empty folder with no project'
    )
  }
  return request.sandbox
}

export const profileNamed = (
  profiles: ReadonlyArray<SandboxProfile>,
  wanted: string
): SandboxProfile => {
  const key = wanted.toLowerCase()
  const found = profiles.find(
    (profile) => profile.id.toLowerCase() === key || profile.name.toLowerCase() === key
  )
  if (found !== undefined) return found
  if (profiles.length === 0) {
    throw new SandboxFailure(422, "There are no sandbox profiles yet; create one first")
  }
  const names = profiles.map((profile) => `${profile.name} (${profile.id})`).join(", ")
  throw new SandboxFailure(422, `No sandbox profile matches "${wanted}". Profiles: ${names}`)
}

type ProjectSource = Pick<CreateSandboxRequest, "projectName" | "repoUrl"> & {
  readonly projectId?: string
}

const projectFor = (
  request: StartAgentRequest,
  projects: ReadonlyArray<AccountProject>
): ProjectSource => {
  if (request.checkout === "none") return {}
  const wanted = request.project
  if (wanted === undefined) {
    throw new SandboxFailure(
      422,
      `Pass project (an id or name), or checkout: "none" for an empty folder. ${projectHint(projects)}`
    )
  }
  const given = request.callerDefaults?.project
  const found = projectMatching(projects, wanted)
  if (given !== undefined) {
    return { projectId: found?.id ?? wanted, projectName: given.name, repoUrl: given.repoUrl }
  }
  if (found === undefined) {
    throw new SandboxFailure(422, `No project matches "${wanted}". ${projectHint(projects)}`)
  }
  return projectSource(found)
}

export const accountProjects = async (
  context: ManagerContext
): Promise<ReadonlyArray<AccountProject>> => {
  const machines = new Map(
    (await context.deps.account.presences()).map((presence) => [
      presence.deviceId,
      machineIdOf(presence)
    ])
  )
  machines.set(CLOUD_CREATOR, CLOUD_CREATOR)
  return (await context.deps.environment.projects()).flatMap((project) => {
    const machineId = machines.get(project.machineId)
    if (machineId === undefined) return []
    const repoKey = project.repoUrl === undefined ? undefined : repoIdentityKey(project.repoUrl)
    return [{ ...project, ...(repoKey === undefined ? {} : { repoKey }), machineId }]
  })
}

export const withProjectSource = async (
  context: ManagerContext,
  request: CreateSandboxRequest
): Promise<CreateSandboxRequest> => {
  if (request.repoUrl !== undefined || request.restoreFrom !== undefined) return request
  const found = projectMatching(await accountProjects(context), request.projectId)
  if (found === undefined) return request
  const { projectId: _projectId, ...source } = projectSource(found)
  return { ...source, ...request }
}

export const projectMatching = (
  projects: ReadonlyArray<AccountProject>,
  wanted: string
): AccountProject | undefined => {
  const key = wanted.toLowerCase()
  const matches = projects.filter(
    (project) => project.id.toLowerCase() === key || project.name.toLowerCase() === key
  )
  return matches.find((project) => project.repoUrl !== undefined) ?? matches[0]
}

export const projectSource = (project: AccountProject): ProjectSource => ({
  projectId: project.id,
  projectName: project.name,
  ...(project.repoUrl === undefined ? {} : { repoUrl: project.repoUrl })
})

const projectHint = (projects: ReadonlyArray<AccountProject>): string => {
  const names = [...new Set(projects.map((project) => project.name))]
  if (names.length === 0) return "Codevisor Cloud has no saved projects yet."
  return `Projects: ${names.join(", ")}.`
}
