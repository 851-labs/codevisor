import type { CloudMachinePresence, Sandbox, SandboxProfile } from "@codevisor/api"
import {
  readProfileOptions,
  type BootstrapRequest,
  type SandboxFieldValues,
  type SandboxProvider
} from "@codevisor/sandboxes/core"

import { adapterOf, type Catalog, type StoredAccount } from "./catalog.js"
import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import { withCertainStatus } from "./provider-project.js"
import type { SandboxRecords, StoredSandbox } from "./records.js"
import type { SandboxServices } from "./services.js"

export interface SandboxAccountLink {
  readonly reconnect?: (workspaceId: string, deviceId: string, chatKey: string) => Promise<void>
  readonly presences: (mode?: "connected") => Promise<ReadonlyArray<CloudMachinePresence>>
  readonly invite: (provider: string, sandboxId: string) => Promise<string>
  readonly redeemedDevices: (
    sandboxIds: ReadonlyArray<string>,
    since?: number
  ) => Promise<ReadonlyMap<string, string>>
  readonly remove: (deviceId: string) => Promise<void>
}

export type CloudBootstrap = Omit<
  BootstrapRequest,
  "inviteCode" | "machineName" | "preinstalled" | "platform"
>

export interface ManagerDeps {
  readonly services: SandboxServices
  readonly userId: string
  readonly records: SandboxRecords
  readonly catalog: Catalog
  readonly environment: MachineEnvironment
  readonly account: SandboxAccountLink
  readonly bootstrap: CloudBootstrap
  readonly log: (sandboxId: string, lines: ReadonlyArray<string>) => Promise<void>
}

export interface ConnectedProvider {
  readonly provider: SandboxProvider
}

export interface ConfiguredProvider extends ConnectedProvider {
  readonly options: SandboxFieldValues
}

export const CLOUD_CREATOR = "codevisor-cloud"
export const SANDBOX_OWNER_TAG = "codevisor-cloud"

export const connectFor = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox
): Promise<ConnectedProvider> => {
  if (sandbox.accountId === undefined)
    return connectOwner(deps, (await savedProfile(deps, sandbox)) ?? sandbox)
  const { provider } = await connectOwner(deps, sandbox)
  return { provider: withCertainStatus(deps, provider, sandbox) }
}

export const connectWithOptions = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox
): Promise<ConfiguredProvider> => {
  const { provider } = await connectFor(deps, sandbox)
  const profile = await savedProfile(deps, sandbox)
  return { provider, options: readProfileOptions(provider.definition, profile?.values ?? {}) }
}

export const connectForSetup = async (
  deps: ManagerDeps,
  sandbox: Sandbox
): Promise<ConfiguredProvider> => {
  const profile = await savedProfile(deps, sandbox)
  if (profile === undefined)
    throw new SandboxFailure(404, `${sandbox.name} has no sandbox profile any more`)
  return connectProfile(deps, profile)
}

export const connectProfile = async (
  deps: ManagerDeps,
  profile: SandboxProfile
): Promise<ConfiguredProvider> => {
  const { provider } = await connectOwner(deps, profile)
  return { provider, options: readProfileOptions(provider.definition, profile.values) }
}

const savedProfile = async (
  deps: ManagerDeps,
  { profileId }: Sandbox
): Promise<SandboxProfile | undefined> => {
  if (profileId === undefined) return undefined
  return deps.catalog.profile(profileId)
}

const connectOwner = async (
  deps: ManagerDeps,
  owner: Pick<SandboxProfile, "provider" | "accountId">
): Promise<ConnectedProvider> => {
  const adapter = adapterOf(deps.services, owner.provider)
  let account: StoredAccount | undefined
  if (owner.accountId !== undefined) account = await deps.catalog.account(owner.accountId)
  if (adapter.definition.accountFields.length > 0 && account === undefined) {
    throw new SandboxFailure(409, `Add a ${adapter.definition.displayName} provider first`)
  }
  return { provider: adapter.connect(account?.values ?? {}) }
}

export interface RecordWriter {
  readonly current: () => StoredSandbox
  readonly update: (patch: Partial<StoredSandbox>) => Promise<Sandbox>
  readonly replace: (next: StoredSandbox) => Promise<Sandbox>
}

export const recordWriter = (deps: ManagerDeps, initial: StoredSandbox): RecordWriter => {
  let latest = initial
  let writes: Promise<unknown> = Promise.resolve()
  const replace = async (next: StoredSandbox): Promise<Sandbox> => {
    latest = next
    const write = writes.then(() => {
      if (!initial.setupOwner) return deps.records.put(next)
      return deps.services.store.setups.save(
        { userId: deps.userId, id: initial.id, owner: initial.setupOwner },
        next
      )
    })
    writes = write.catch(() => undefined)
    await write
    return next
  }
  return {
    current: () => latest,
    update: (patch) => replace({ ...latest, ...patch }),
    replace
  }
}

export const isoNow = (deps: ManagerDeps): string =>
  new Date(deps.services.runtime.clock.now()).toISOString()
