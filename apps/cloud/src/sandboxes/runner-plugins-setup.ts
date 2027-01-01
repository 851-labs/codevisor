import {
  latestSyncTimestamp,
  nextSyncTimestamp,
  type SyncEntryRecord
} from "@codevisor/sync/entries"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import type { CloudEnv } from "../env.js"
import { personWriting, writeEnvironment } from "./environment-routes.js"
import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import { CLOUD_CREATOR } from "./manager-deps.js"
import { requireAccountGrant } from "./runner-plugins-auth.js"
import {
  bundledAccountPlugin,
  pluginAccounts,
  type BundledAccountPlugin,
  type RunnerPluginAccount
} from "./runner-plugins-catalog.js"
import type { SandboxServices } from "./services.js"
import { settledSandboxRequest } from "./settings-routes.js"
import { credentialCoordinator, seedSandboxCredential } from "./token-routes.js"
import type { CredentialReference, SignInBundle } from "./tokens.js"

export const runnerPluginSetupRoutes = new Hono<{ Bindings: CloudEnv }>()

const collection = "/api/sandbox-environment/plugins/:name/accounts"
const member = `${collection}/:accountId` as const
const setupLimit = bodyLimit({ maxSize: 64_000 })
const namespace = "plugin-accounts"

type Context = Parameters<typeof personWriting>[0]

interface Owner {
  readonly env: CloudEnv
  readonly services: SandboxServices
  readonly userId: string
}

interface Installation {
  readonly plugin: BundledAccountPlugin
  readonly entries: readonly SyncEntryRecord[]
  readonly accounts: readonly RunnerPluginAccount[]
}

runnerPluginSetupRoutes.get(collection, (c) =>
  settledSandboxRequest(c, async () => {
    const { environment } = await personWriting(c)
    const { accounts } = await installation(environment, c.req.param("name"))
    return c.json({ accounts: accounts.map(summary) })
  })
)

runnerPluginSetupRoutes.post(collection, setupLimit, (c) => save(c, c.req.param("name")))
runnerPluginSetupRoutes.put(member, setupLimit, (c) =>
  save(c, c.req.param("name"), c.req.param("accountId"))
)

runnerPluginSetupRoutes.delete(member, (c) =>
  settledSandboxRequest(c, async () => {
    const {
      services,
      caller: { userId }
    } = await personWriting(c)
    await writeEnvironment(c.env, userId, async (environment) => {
      const installed = await installation(environment, c.req.param("name"))
      const account = ownedAccount(installed, c.req.param("accountId"))
      await storeAccount(
        environment,
        installed.entries,
        services.runtime.clock.now(),
        account.id,
        null
      )
      await revoke({ env: c.env, services, userId }, installed.plugin, account)
    })
    return c.body(null, 204)
  })
)

const save = (c: Context, name: string, accountId?: string) =>
  settledSandboxRequest(c, async () => {
    const {
      services,
      caller: { userId }
    } = await personWriting(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    const owner = { env: c.env, services, userId }
    let seeded: CredentialReference | undefined
    try {
      const result = await writeEnvironment(c.env, userId, async (environment) => {
        const installed = await installation(environment, name)
        if (!installed.plugin.enabled) throw new SandboxFailure(409, "Enable the plugin first")
        let previous: RunnerPluginAccount | undefined
        if (accountId !== undefined) previous = ownedAccount(installed, accountId)

        const { runtime } = services
        const now = runtime.clock.now()
        const id = previous?.id ?? runtime.newId()
        const { record, bundle } = accountInput(installed, raw, id, now, previous)
        seeded = await seedSandboxCredential(c.env, services, userId, bundle)
        const account = { ...record, credential: seeded }
        await storeAccount(environment, installed.entries, now, id, account)
        if (previous) await revoke(owner, installed.plugin, previous)
        return summary(account)
      })
      return c.json(result)
    } catch (cause) {
      if (seeded) await revokeCredential(owner, seeded)
      throw cause
    }
  })

const installation = async (
  environment: MachineEnvironment,
  name: string
): Promise<Installation> => {
  const plugin = await bundledAccountPlugin(environment, name)
  const entries = await environment.entries(namespace)
  const accounts = pluginAccounts(entries).filter((account) => account.plugin === plugin.catalogId)
  return { plugin, entries, accounts }
}

const ownedAccount = (installed: Installation, id: string) => {
  const account = installed.accounts.find((candidate) => candidate.id === id)
  if (!account) throw new SandboxFailure(404, "No such plugin account")
  return account
}

const summary = ({
  id,
  plugin,
  label,
  identity,
  method,
  status,
  createdAt
}: RunnerPluginAccount) => ({ id, plugin, label, identity, method, status, createdAt })

const common = { catalogId: z.string(), label: z.string().trim().min(1).max(256).optional() }
const accountRequest = z.union([
  z.strictObject({ ...common, values: z.record(z.string(), z.string().trim().min(1)) }),
  z.strictObject({
    ...common,
    accessToken: z.string().regex(/^[!-~]+$/),
    expiresAt: z.int().positive().optional()
  })
])

const invalid = () => new SandboxFailure(400, "Provide credentials for this bundled plugin")
const minimumValidityMs = 5 * 60_000

const accountInput = (
  { plugin, accounts }: Installation,
  raw: unknown,
  id: string,
  now: number,
  previous?: RunnerPluginAccount
) => {
  const parsed = accountRequest.safeParse(raw)
  if (!parsed.success || parsed.data.catalogId !== plugin.catalogId) throw invalid()
  const input = parsed.data
  const { values, secrets, accessToken, expiresAt } = credentials(plugin, input, now)
  const identity = values.email
  const label = input.label ?? previous?.label ?? identity ?? plugin.name
  if (accounts.some((item) => item.id !== id && item.label.toLowerCase() === label.toLowerCase()))
    throw new SandboxFailure(409, "Choose a different account label")

  for (const secret of [accessToken, ...Object.values(secrets)]) {
    if (secret && (label.includes(secret) || identity?.includes(secret))) throw invalid()
  }

  const record: Omit<RunnerPluginAccount, "credential"> = {
    id,
    label,
    identity,
    plugin: plugin.catalogId,
    method: plugin.spec.oauth ? "oauth2" : "fields",
    values,
    secretsSet: Object.keys(secrets).toSorted(),
    status: "ok",
    createdAt: previous?.createdAt ?? new Date(now).toISOString()
  }
  const bundle: SignInBundle = {
    harnessId: "plugin",
    providerId: plugin.catalogId,
    subject: id,
    ownership: "managed",
    accessToken,
    expiresAt,
    ...(!plugin.spec.oauth && { authMethod: "apiKey" }),
    credential: { secrets }
  }
  return { record, bundle }
}

interface Credentials {
  readonly values: Record<string, string>
  readonly secrets: Record<string, string>
  readonly accessToken: string
  readonly expiresAt: number
}

const credentials = (
  { spec }: BundledAccountPlugin,
  input: z.infer<typeof accountRequest>,
  now: number
): Credentials => {
  if ("accessToken" in input) {
    if (!spec.oauth || spec.fields.length) throw invalid()
    const expiresAt = input.expiresAt ?? Number.MAX_SAFE_INTEGER
    if (expiresAt <= now + minimumValidityMs)
      throw new SandboxFailure(400, "Provide a current access token")
    return { values: {}, secrets: {}, accessToken: input.accessToken, expiresAt }
  }
  if (spec.oauth) throw invalid()

  const values: Record<string, string> = {}
  const secrets: Record<string, string> = {}
  const keys = new Set(Object.keys(input.values))
  for (const field of spec.fields) {
    const value = input.values[field.key]
    if (!value || !keys.delete(field.key)) throw invalid()
    if (field.type === "secret") secrets[field.key] = value
    else if (field.type === "email" && field.key === "email" && z.email().safeParse(value).success)
      values.email = value.toLowerCase()
    else throw invalid()
  }
  if (keys.size || !Object.keys(secrets).length) throw invalid()
  return { values, secrets, accessToken: "", expiresAt: Number.MAX_SAFE_INTEGER }
}

const storeAccount = async (
  environment: MachineEnvironment,
  entries: readonly SyncEntryRecord[],
  now: number,
  key: string,
  value: RunnerPluginAccount | null
) => {
  const timestamp = nextSyncTimestamp(CLOUD_CREATOR, latestSyncTimestamp(entries), now)
  const changed = await environment.merge(namespace, [
    { key, value, deleted: value === null, timestamp }
  ])
  if (changed !== 1) throw new SandboxFailure(409, "The plugin account changed")
}

const revoke = async (owner: Owner, plugin: BundledAccountPlugin, account: RunnerPluginAccount) => {
  const { env, userId, services } = owner
  const { credential } = account
  const active = await credentialCoordinator(env, userId, credential.id)({ action: "read" })
  if (active.status === "revoked" || active.status === "missing") return
  const crypto = services.runtime.signIns
  if (!crypto || !active.credential) throw new SandboxFailure(503, "Sign-ins are unavailable")
  try {
    const bundle = crypto.open(credential, active.credential.sealed)
    requireAccountGrant(bundle, { ...account, status: "ok" }, plugin.spec)
  } catch {
    throw new SandboxFailure(409, "The sign-in does not match this account")
  }
  await revokeCredential(owner, credential)
}

const revokeCredential = async ({ env, userId }: Owner, credential: CredentialReference) => {
  const result = await credentialCoordinator(env, userId, credential.id)({ action: "revoke" })
  if (result.status !== "revoked") throw new SandboxFailure(503, "Could not revoke the sign-in")
}
