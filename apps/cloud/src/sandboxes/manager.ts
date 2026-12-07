import type { CreateSandboxRequest, Sandbox, SandboxSetupStage } from "@codevisor/api"

import { messageOf, SandboxFailure } from "./errors.js"
import { connectProfile, isoNow, type ManagerDeps } from "./manager-deps.js"
import { provision } from "./pipeline.js"
import { startSandbox, stopSandbox } from "./power.js"
import { isStanding } from "./records.js"
import { destroySandbox } from "./teardown.js"
import { tendSandbox } from "./tend.js"

export const CLOUD_CREATOR = "codevisor-cloud"

export interface SandboxManager {
  readonly create: (request: CreateSandboxRequest) => Promise<Sandbox>
  readonly start: (id: string) => Promise<Sandbox>
  readonly stop: (id: string) => Promise<Sandbox>
  readonly destroy: (id: string) => Promise<Sandbox>
  readonly tend: () => Promise<void>
}

const busy = new Set<string>()

export const sandboxManager = (deps: ManagerDeps): SandboxManager => {
  const { runtime } = deps.services
  const key = (id: string) => `${deps.userId}\n${id}`
  const exclusively = (id: string, work: () => Promise<unknown>): void => {
    if (busy.has(key(id)))
      throw new SandboxFailure(409, "That sandbox is busy; try again in a moment")
    busy.add(key(id))
    runtime.detach(
      work()
        .catch((cause: unknown) => deps.log(id, [messageOf(cause)]))
        .finally(() => busy.delete(key(id)))
    )
  }
  const standing = async (id: string): Promise<Sandbox> => {
    const sandbox = await deps.records.existing(id)
    if (sandbox.createdOn !== CLOUD_CREATOR) {
      throw new SandboxFailure(409, `${sandbox.name} is managed by one of your Macs`)
    }
    return sandbox
  }

  return {
    create: async (request) => {
      const profile = await deps.catalog.profile(request.profileId)
      if (profile === undefined)
        throw new SandboxFailure(404, `No sandbox profile ${request.profileId}`)
      const { provider, options } = await connectProfile(deps, profile)
      const plan = (await provider.plan?.(options)) ?? {
        stages: provider.provisionStages,
        preinstalled: false
      }
      const id = request.id?.toLowerCase() ?? runtime.newId()
      if ((await deps.records.get(id)) !== undefined) {
        throw new SandboxFailure(409, `A sandbox ${id} already exists`)
      }
      const stages: ReadonlyArray<SandboxSetupStage> = [
        ...plan.stages,
        ...(plan.preinstalled ? [] : ["install" as const]),
        "signIn",
        "sync",
        "clone"
      ]
      const sandbox: Sandbox = {
        id,
        provider: profile.provider,
        name: request.name?.trim() || `${profile.name} ${id.slice(0, 8)}`,
        projectId: request.projectId,
        ...(request.projectName === undefined ? {} : { projectName: request.projectName }),
        ...(request.repoUrl === undefined ? {} : { repoUrl: request.repoUrl }),
        profileId: profile.id,
        profileName: profile.name,
        ...(profile.accountId === undefined ? {} : { accountId: profile.accountId }),
        state: "creating",
        createdAt: isoNow(deps),
        createdOn: CLOUD_CREATOR,
        plan: stages,
        ...(request.workspaceId === undefined
          ? {}
          : { workspaceId: request.workspaceId.toLowerCase() }),
        ...(request.defersWorkspace === true ? { defersWorkspace: true } : {}),
        ...(request.harnessId === undefined ? {} : { harnessId: request.harnessId }),
        ...(request.agent === undefined ? {} : { agent: request.agent })
      }
      await deps.records.put(sandbox)
      exclusively(id, () => provision(deps, sandbox))
      return sandbox
    },
    start: async (id) => {
      const sandbox = await standing(id)
      if (sandbox.power === undefined) return sandbox
      exclusively(id, () => startSandbox(deps, sandbox))
      return { ...sandbox, power: "waking" }
    },
    stop: async (id) => {
      const sandbox = await standing(id)
      if (sandbox.power !== undefined) return sandbox
      exclusively(id, () => stopSandbox(deps, sandbox))
      return sandbox
    },
    destroy: async (id) => {
      const sandbox = await standing(id)
      exclusively(id, () => destroySandbox(deps, sandbox))
      return { ...sandbox, state: "destroying" }
    },
    tend: async () => {
      for (const sandbox of await deps.records.list()) {
        if (
          !isStanding(sandbox) ||
          sandbox.createdOn !== CLOUD_CREATOR ||
          busy.has(key(sandbox.id))
        ) {
          continue
        }
        busy.add(key(sandbox.id))
        await tendSandbox(deps, sandbox)
          .catch((cause: unknown) =>
            deps.log(sandbox.id, [`Checking on it failed: ${messageOf(cause)}`])
          )
          .finally(() => busy.delete(key(sandbox.id)))
      }
    }
  }
}
