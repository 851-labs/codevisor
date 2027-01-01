import { credentialPointer } from "@codevisor/harness-manager/sign-ins"
import type { SyncEntryRecord } from "@codevisor/sync/entries"
import { z } from "zod"

import { bundledPlugin, https } from "./environment-setup.js"
import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import { CLOUD_CREATOR } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"
import { accountFields, requireAccountGrant, requireMcpGrant } from "./runner-plugins-auth.js"
import {
  enabledPlugins,
  type RunnerPlugin,
  type RunnerPluginAccount
} from "./runner-plugins-catalog.js"
import { runnerHost } from "./runner-setup.js"
import type { CredentialReference, SignInBundle } from "./tokens.js"

export interface SandboxGrant {
  readonly reference: CredentialReference
  readonly validate: (bundle: SignInBundle) => void
  readonly deliver: (bundle: SignInBundle) => SignInBundle
}

export const activeAssignment = (records: readonly StoredSandbox[], deviceId: string) => {
  const assigned = records.filter(
    (item) => item.deviceId === deviceId && item.createdOn === CLOUD_CREATOR && isActive(item)
  )
  const [sandbox] = assigned
  if (assigned.length !== 1 || !sandbox)
    throw new SandboxFailure(403, "Only the assigned sandbox can access this environment")
  return sandbox
}

export const assignedIntegrations = async (
  environment: MachineEnvironment,
  userId: string,
  deviceId: string
) => {
  const [servers, accounts] = await Promise.all([
    environment.entries("mcps"),
    environment.entries("plugin-accounts")
  ])
  const snapshot = {
    ...environment,
    entries: async (namespace: string) => {
      if (namespace === "mcps") return servers
      if (namespace === "plugin-accounts") return accounts
      return environment.entries(namespace)
    }
  }
  const enabled = await enabledPlugins(snapshot, userId, deviceId)
  const plugins = new Map(enabled.map((plugin) => [plugin.name, plugin]))
  const grants = new Map<string, SandboxGrant>()
  const assignedAccounts = new Map<string, RunnerPluginAccount>()
  const definitions: SyncEntryRecord[] = []
  for (const entry of servers) {
    const plugin = plugins.get(entry.key)
    if (!plugin) continue
    const value = definitionFor(entry, plugin)
    if (!value) continue

    definitions.push({ ...entry, value })
    const mcp = mcpGrant(plugin)
    if (mcp) grants.set(mcp.reference.id, mcp)
    for (const account of plugin.accounts) {
      assignedAccounts.set(account.id, account)
      grants.set(account.credential.id, accountGrant(plugin, account))
    }
  }

  const linked = accounts.flatMap((entry) => {
    const account = assignedAccounts.get(entry.key)
    if (!account) return []
    return [{ ...entry, value: { ...account, credential: pointer(account.credential) } }]
  })
  return {
    namespaces: [
      { namespace: "mcps", entries: definitions },
      { namespace: "plugin-accounts", entries: linked }
    ],
    grants
  }
}

const isActive = (sandbox: StoredSandbox) => {
  if (
    sandbox.cancelled ||
    sandbox.power === "paused" ||
    sandbox.replacingDevice === sandbox.deviceId
  )
    return false
  if (sandbox.runner)
    return (
      runnerHost(sandbox, sandbox.platform) &&
      sandbox.state === "ready" &&
      !sandbox.power &&
      !sandbox.replacingDevice
    )
  return sandbox.state === "ready" || sandbox.state === "syncing" || sandbox.state === "cloning"
}

const syncedFields = z.object({
  catalogVersion: z.string().optional(),
  command: z.string().optional(),
  oauthScope: z.string().optional()
})

const pointer = ({ id }: CredentialReference) => ({ id, cloud: true })

const definitionFor = (entry: SyncEntryRecord, plugin: RunnerPlugin) => {
  const parsed = syncedFields.safeParse(entry.value)
  if (!parsed.success) return undefined
  const { catalogVersion, command, oauthScope } = parsed.data
  const { name, enabled, catalogId, transport, authType, url, headers, bearerToken } = plugin
  if (transport === "stdio") {
    if (!catalogId || authType !== "none" || plugin.accountUrl) return undefined
    const bundled = bundledPlugin(name, catalogId, enabled)
    if (bundled?.command !== command) return undefined
    return bundled
  }

  if (!url || !https.safeParse(url).success) return undefined
  if (plugin.accountSpec && plugin.accountUrl !== new URL(url).href) return undefined
  const remote = {
    name,
    enabled,
    catalogId,
    catalogVersion,
    transport,
    args: [],
    authType,
    url,
    headers,
    oauthScope
  }
  if (authType !== "oauth") return { ...remote, bearerToken }
  if (bearerToken || plugin.accountSpec) return undefined

  const reference = credentialPointer(plugin.oauthCredential)
  if (!reference || !("key" in reference)) return { ...remote, oauthCredential: null }
  return { ...remote, oauthCredential: pointer(reference) }
}

const mcpGrant = (plugin: RunnerPlugin): SandboxGrant | undefined => {
  if (plugin.auth !== "mcpOAuth" || !plugin.url) return undefined
  const reference = credentialPointer(plugin.oauthCredential)
  if (!reference || !("key" in reference)) return undefined

  const url = new URL(plugin.url)
  return {
    reference,
    validate: (bundle) => requireMcpGrant(bundle, url),
    deliver: accessToken
  }
}

const accountGrant = (plugin: RunnerPlugin, account: RunnerPluginAccount): SandboxGrant => {
  const spec = plugin.accountSpec!
  return {
    reference: account.credential,
    validate: (bundle) => requireAccountGrant(bundle, account, spec),
    deliver: (bundle) => {
      const fields = accountFields(spec, account, bundle)
      const secrets = Object.fromEntries(
        spec.fields.flatMap(({ key, type }) => {
          if (type !== "secret" || !Object.hasOwn(fields, key)) return []
          return [[key, fields[key]]]
        })
      )
      return { ...accessToken(bundle), credential: { secrets } }
    }
  }
}

const accessToken = (bundle: SignInBundle): SignInBundle => ({
  harnessId: bundle.harnessId,
  subject: bundle.subject,
  accessToken: bundle.accessToken,
  expiresAt: bundle.expiresAt,
  ownership: bundle.ownership,
  ...(bundle.authMethod && { authMethod: bundle.authMethod })
})
