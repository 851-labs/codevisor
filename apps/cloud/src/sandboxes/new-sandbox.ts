import type { CreateSandboxRequest, SandboxProfile, SandboxSetupStage } from "@codevisor/api"
import type { ProvisionPlan } from "@codevisor/sandboxes/core"

import { CLOUD_CREATOR, isoNow, type ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"

export interface NewSandbox extends Pick<
  StoredSandbox,
  "runner" | "cloudRecovery" | "previousDeviceIds" | "agentId"
> {
  readonly id: string
  readonly profile: SandboxProfile
  readonly plan: ProvisionPlan
  readonly releaseChannel: "stable" | "alpha"
  readonly request: CreateSandboxRequest
  readonly replacing: string | undefined
}

export const newSandbox = (
  deps: ManagerDeps,
  {
    id,
    profile,
    plan,
    releaseChannel,
    request,
    replacing,
    runner,
    cloudRecovery,
    previousDeviceIds,
    agentId
  }: NewSandbox
) => {
  const stages: ReadonlyArray<SandboxSetupStage> = [
    ...plan.stages,
    ...(plan.preinstalled ? [] : ["install" as const]),
    "signIn",
    "sync",
    "clone"
  ]
  return {
    provisionId: deps.services.runtime.newId(),
    setupOwner: deps.services.runtime.newId(),
    id,
    provider: profile.provider,
    name: request.name?.trim() || `${profile.name} ${id.slice(0, 8)}`,
    releaseChannel,
    projectId: request.projectId,
    ...(request.projectName === undefined ? {} : { projectName: request.projectName }),
    ...(request.repoUrl === undefined ? {} : { repoUrl: request.repoUrl }),
    profileId: profile.id,
    profileName: profile.name,
    ...(profile.accountId === undefined ? {} : { accountId: profile.accountId }),
    state: "creating",
    createdAt: isoNow(deps),
    createdOn: CLOUD_CREATOR,
    archiveMigration: { state: "complete" },
    plan: stages,
    ...(request.workspaceId === undefined
      ? {}
      : { workspaceId: request.workspaceId.toLowerCase() }),
    ...(request.defersWorkspace || request.agent ? { defersWorkspace: true } : {}),
    ...(request.harnessId === undefined ? {} : { harnessId: request.harnessId }),
    ...(request.agent === undefined || replacing ? {} : { agent: request.agent }),
    ...(replacing ? { replacingDevice: replacing } : {}),
    ...(runner ? { runner } : {}),
    ...(cloudRecovery ? { cloudRecovery: true } : {}),
    ...(previousDeviceIds ? { previousDeviceIds } : {}),
    ...(replacing && agentId ? { agentId } : {}),
    ...((replacing && request.restoreFrom === id) || request.restoresWorkspace === true
      ? { restoresWorkspace: true }
      : {}),
    ...(request.hasSavedWork === true ? { hasSavedWork: true } : {}),
    ...(request.hasSavedChats === true ? { hasSavedChats: true } : {}),
    ...(request.restoreFrom === undefined ? {} : { restoreFrom: request.restoreFrom })
  } satisfies StoredSandbox
}
