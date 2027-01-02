import {
  SandboxFieldValues,
  SandboxProfile,
  SandboxProviderKind,
  type SandboxAccount,
  type SandboxAccountMaximumsResponse,
  type SandboxProfileAvailability,
  type SaveSandboxAccountRequest,
  type SaveSandboxProfileRequest
} from "@codevisor/api"
import {
  keepingSecrets,
  readAccountValues,
  readProfileOptions,
  SandboxChoiceNeeded,
  SandboxFieldError,
  secretsSet,
  withoutSecrets,
  type ProviderProject,
  type SandboxAdapter,
  type SandboxProfileLimits,
  type SandboxProviderDefinition,
  type SandboxProviderId
} from "@codevisor/sandboxes/core"
import { Option, Schema } from "effect"

import { messageOf, SandboxFailure } from "./errors.js"
import type { SandboxServices } from "./services.js"

const StoredAccount = Schema.Struct({
  id: Schema.String,
  provider: SandboxProviderKind,
  label: Schema.optional(Schema.String),
  identity: Schema.optional(Schema.String),
  values: SandboxFieldValues,
  project: Schema.optional(Schema.Struct({ id: Schema.String, name: Schema.String })),
  createdAt: Schema.String
})
export type StoredAccount = typeof StoredAccount.Type

const decodeAccount = Schema.decodeUnknownOption(StoredAccount)
const storedProfile = Schema.decodeUnknownOption(SandboxProfile)
const decodeProfile = (raw: unknown) =>
  Option.map(storedProfile(raw), (profile) => {
    if (profile.provider !== "runpod" || !("pauseAfter" in profile.values)) return profile
    const { pauseAfter: _removed, ...values } = profile.values
    return { ...profile, values }
  })

export interface Catalog {
  readonly accounts: () => Promise<ReadonlyArray<SandboxAccount>>
  readonly storedAccounts: () => Promise<ReadonlyArray<StoredAccount>>
  readonly account: (id: string) => Promise<StoredAccount | undefined>
  readonly projectOf: (accountId: string) => Promise<ProviderProject | undefined>
  readonly createAccount: (request: SaveSandboxAccountRequest) => Promise<SandboxAccount>
  readonly updateAccount: (
    id: string,
    request: SaveSandboxAccountRequest
  ) => Promise<SandboxAccount>
  readonly removeAccount: (id: string, cascade: boolean) => Promise<{ readonly last: boolean }>
  readonly profiles: () => Promise<ReadonlyArray<SandboxProfile>>
  readonly profile: (id: string) => Promise<SandboxProfile | undefined>
  readonly createProfile: (request: SaveSandboxProfileRequest) => Promise<SandboxProfile>
  readonly updateProfile: (
    id: string,
    request: SaveSandboxProfileRequest
  ) => Promise<SandboxProfile>
  readonly removeProfile: (id: string) => Promise<void>
  readonly availability: () => Promise<ReadonlyArray<SandboxProfileAvailability>>
  readonly accountOptions: (id: string) => Promise<SandboxAccountMaximumsResponse>
}

export interface CatalogDeps {
  readonly services: SandboxServices
  readonly userId: string
  readonly sandboxesUsing: (accountId: string) => Promise<number>
  readonly retireSandboxes: (accountId: string) => Promise<void>
  readonly accountReplaced: (accountId: string) => Promise<void>
}

export const catalog = (deps: CatalogDeps): Catalog => {
  const { services, userId } = deps
  const { store, runtime } = services
  const isoNow = () => new Date(runtime.clock.now()).toISOString()

  const storedAccounts = async (): Promise<ReadonlyArray<StoredAccount>> => {
    const names = await store.secretNames(userId, "provider-account")
    const accounts = await Promise.all(
      names.map(async (name) => decodeAccount(await store.secret(userId, "provider-account", name)))
    )
    return accounts.flatMap(Option.toArray).toSorted(byCreation)
  }
  const account = async (id: string) =>
    Option.getOrUndefined(decodeAccount(await store.secret(userId, "provider-account", id)))
  const existingAccount = async (id: string): Promise<StoredAccount> => {
    const found = await account(id)
    if (found === undefined) throw new SandboxFailure(404, `No sandbox provider ${id}`)
    return found
  }
  const profiles = async (): Promise<ReadonlyArray<SandboxProfile>> =>
    (await store.profiles(userId))
      .flatMap((raw) => Option.toArray(decodeProfile(raw)))
      .toSorted(byCreation)
  const profile = async (id: string) =>
    Option.getOrUndefined(decodeProfile(await store.profile(userId, id)))
  const existingProfile = async (id: string): Promise<SandboxProfile> => {
    const found = await profile(id)
    if (found === undefined) throw new SandboxFailure(404, `No sandbox profile ${id}`)
    return found
  }
  const accountAdapter = (provider: SandboxProviderId): SandboxAdapter => {
    const adapter = adapterOf(services, provider)
    if (adapter.definition.accountFields.length === 0) {
      throw new SandboxFailure(400, `${adapter.definition.displayName} doesn't use providers`)
    }
    return adapter
  }
  const save = async (adapter: SandboxAdapter, stored: StoredAccount): Promise<SandboxAccount> => {
    await store.putSecret(userId, "provider-account", stored.id, stored)
    return summary(adapter.definition, stored)
  }
  const projectOf = async (stored: StoredAccount): Promise<ProviderProject | undefined> => {
    if (stored.project !== undefined) return stored.project
    const adapter = services.adapter(stored.provider)
    const project = await adapter?.projectOf?.(stored.values).catch(() => undefined)
    if (project !== undefined)
      await store.putSecret(userId, "provider-account", stored.id, { ...stored, project })
    return project
  }
  const validProfile = async (request: SaveSandboxProfileRequest) => {
    const name = request.name.trim()
    if (name === "") throw invalidField("name", "Name is required")
    const adapter = adapterOf(services, request.provider)
    const { definition } = adapter
    const linked = await profileAccount(definition, request.accountId)
    let limits: SandboxProfileLimits | undefined
    if (linked) limits = await limitsOf(adapter, linked)
    const values = asFieldInput(() =>
      readProfileOptions(definition, request.values, limits?.maximums, limits?.choices)
    )
    return {
      name,
      provider: request.provider,
      ...(linked === undefined ? {} : { accountId: linked.id }),
      values
    }
  }
  const profileAccount = async (
    definition: SandboxProviderDefinition,
    accountId: string | undefined
  ): Promise<StoredAccount | undefined> => {
    if (definition.accountFields.length === 0) return undefined
    if (accountId === undefined)
      throw new SandboxFailure(400, `Choose a ${definition.displayName} provider`)
    const linked = await account(accountId)
    if (linked?.provider !== definition.id) {
      throw new SandboxFailure(400, `Choose a ${definition.displayName} provider`)
    }
    return linked
  }

  return {
    accounts: async () =>
      (await storedAccounts()).flatMap((stored) => {
        const adapter = services.adapter(stored.provider)
        return adapter === undefined ? [] : [summary(adapter.definition, stored)]
      }),
    storedAccounts,
    account,
    projectOf: async (accountId) => {
      const stored = await account(accountId)
      return stored === undefined ? undefined : projectOf(stored)
    },
    createAccount: async (request) => {
      const adapter = accountAdapter(request.provider)
      const values = asFieldInput(() => readAccountValues(adapter.definition, request.values))
      const accepted = await verified(adapter, values)
      return save(adapter, {
        id: runtime.newId(),
        provider: request.provider,
        ...labelOf(request),
        ...accepted,
        ...(await projectIn(adapter, accepted.values)),
        createdAt: isoNow()
      })
    },
    updateAccount: async (id, request) => {
      const previous = await existingAccount(id)
      if (request.provider !== previous.provider) {
        throw new SandboxFailure(400, "A provider can't move to another vendor")
      }
      const adapter = accountAdapter(previous.provider)
      const fields = adapter.definition.accountFields
      const raw = keepingSecrets(fields, previous.values, request.values)
      const values = asFieldInput(() => readAccountValues(adapter.definition, raw))
      const accepted = await verified(adapter, values)
      const { project } = await projectIn(adapter, accepted.values)
      const before = await projectOf(previous)
      const moves = project !== undefined && before !== undefined && project.id !== before.id
      if (moves && (await deps.sandboxesUsing(id)) > 0)
        throw invalidField("apiKey", otherProject(adapter.definition.displayName, before, project))
      const saved = await save(adapter, {
        id,
        provider: previous.provider,
        ...labelOf(request),
        ...accepted,
        ...(project === undefined ? {} : { project }),
        createdAt: previous.createdAt
      })
      await deps.accountReplaced(id)
      return saved
    },
    removeAccount: async (id, cascade) => {
      await existingAccount(id)
      const users = (await profiles()).filter((candidate) => candidate.accountId === id)
      if (cascade) {
        await deps.retireSandboxes(id)
        for (const user of users) await store.removeProfile(userId, user.id)
      } else {
        if (users.length > 0) throw new SandboxFailure(409, inUseByProfiles(users))
        const running = await deps.sandboxesUsing(id)
        if (running > 0) throw new SandboxFailure(409, inUseBySandboxes(running))
      }
      await store.removeSecret(userId, "provider-account", id)
      return { last: (await store.secretNames(userId, "provider-account")).length === 0 }
    },
    profiles,
    profile,
    createProfile: async (request) => {
      const created = { id: runtime.newId(), ...(await validProfile(request)), createdAt: isoNow() }
      await store.putProfile(userId, created.id, created)
      return created
    },
    updateProfile: async (id, request) => {
      const previous = await existingProfile(id)
      const updated = { id, ...(await validProfile(request)), createdAt: previous.createdAt }
      await store.putProfile(userId, id, updated)
      return updated
    },
    removeProfile: async (id) => {
      await existingProfile(id)
      await store.removeProfile(userId, id)
    },
    availability: async () =>
      Promise.all(
        (await profiles()).map(async (candidate) => ({
          profileId: candidate.id,
          ...(await unavailability(services, candidate, account))
        }))
      ),
    accountOptions: async (id) => {
      const stored = await existingAccount(id)
      const adapter = accountAdapter(stored.provider)
      const limits = await limitsOf(adapter, stored)
      if (!adapter.accountChoices) return limits
      return { ...limits, choices: await adapter.accountChoices(stored.values) }
    }
  }
}

export const adapterOf = (
  services: SandboxServices,
  provider: SandboxProviderId
): SandboxAdapter => {
  const adapter = services.adapter(provider)
  if (adapter === undefined) {
    throw new SandboxFailure(400, `Codevisor Cloud can't run ${provider} sandboxes`)
  }
  return adapter
}

const unavailability = async (
  services: SandboxServices,
  profile: SandboxProfile,
  account: (id: string) => Promise<StoredAccount | undefined>
): Promise<{ readonly disabledReason?: string; readonly full?: true }> => {
  const adapter = services.adapter(profile.provider)
  if (adapter === undefined) {
    return { disabledReason: `Codevisor Cloud can't run ${profile.provider} sandboxes` }
  }
  let linked: StoredAccount | undefined
  if (profile.accountId !== undefined) linked = await account(profile.accountId)
  if (adapter.definition.accountFields.length > 0 && linked === undefined) {
    return { disabledReason: `Add a ${adapter.definition.displayName} provider first` }
  }
  try {
    const provider = adapter.connect(linked?.values ?? {})
    const reason = await provider.availability?.(profile.values)
    if (reason !== undefined) return { disabledReason: reason }
    const full = await provider.capacity?.(profile.values)
    return full === undefined ? {} : { disabledReason: full, full: true }
  } catch {
    return {}
  }
}

const limitsOf = async (
  adapter: SandboxAdapter,
  stored: StoredAccount
): Promise<SandboxProfileLimits> => {
  if (adapter.accountLimits) return adapter.accountLimits(stored.values)
  try {
    return { maximums: (await adapter.accountMaximums?.(stored.values)) ?? {} }
  } catch {
    return { maximums: {} }
  }
}

const verified = async (
  adapter: SandboxAdapter,
  values: SandboxFieldValues
): Promise<{ readonly identity?: string; readonly values: SandboxFieldValues }> => {
  try {
    const { identity, resolved } = (await adapter.verify?.(values)) ?? {}
    return { ...(identity === undefined ? {} : { identity }), values: { ...values, ...resolved } }
  } catch (cause) {
    if (cause instanceof SandboxChoiceNeeded) {
      throw new SandboxFailure(409, cause.message, "sandboxChoiceNeeded", { field: cause.field })
    }
    throw new SandboxFailure(
      400,
      `${adapter.definition.displayName} didn't accept these credentials: ${messageOf(cause)}`
    )
  }
}

const projectIn = async (
  adapter: SandboxAdapter,
  values: SandboxFieldValues
): Promise<{ readonly project?: ProviderProject }> => {
  const project = await adapter.projectOf?.(values)
  return project === undefined ? {} : { project }
}

const otherProject = (provider: string, before: ProviderProject, now: ProviderProject): string =>
  `Your sandboxes were made in the ${provider} project “${before.name}”, and this key is for “${now.name}”. Create a key in “${before.name}”, or remove those sandboxes first.`

const summary = (
  definition: SandboxProviderDefinition,
  { project: _project, ...stored }: StoredAccount
): SandboxAccount => ({
  ...stored,
  values: withoutSecrets(definition.accountFields, stored.values),
  secretsSet: secretsSet(definition.accountFields, stored.values)
})

const labelOf = (request: SaveSandboxAccountRequest): { readonly label?: string } => {
  const label = request.label?.trim() ?? ""
  return label === "" ? {} : { label }
}

const asFieldInput = <T>(read: () => T): T => {
  try {
    return read()
  } catch (cause) {
    if (cause instanceof SandboxFieldError) throw invalidField(cause.key, cause.message)
    throw new SandboxFailure(400, messageOf(cause))
  }
}

const invalidField = (key: string, message: string): SandboxFailure =>
  new SandboxFailure(400, message, "sandboxFieldInvalid", { key })

const inUseByProfiles = (users: ReadonlyArray<SandboxProfile>): string => {
  const names = users.map((user) => user.name).join(", ")
  return users.length === 1
    ? `${names} uses this provider; change or delete that profile first`
    : `${names} use this provider; change or delete those profiles first`
}

const inUseBySandboxes = (count: number): string =>
  count === 1
    ? "A sandbox is still running on this provider"
    : `${count} sandboxes are still running on this provider`

const byCreation = (
  a: { readonly createdAt: string; readonly id: string },
  b: { readonly createdAt: string; readonly id: string }
): number => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
