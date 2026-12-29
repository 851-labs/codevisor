import { createHash } from "node:crypto"

import { PluginAccount, PluginAccountSpec } from "@codevisor/api"
import { credentialPointer } from "@codevisor/harness-manager/sign-ins"
import type { SyncEntryRecord } from "@codevisor/sync/entries"
import { Schema } from "effect"
import { z } from "zod"

import bundled from "../generated/plugin-catalog.json"
import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import type { CredentialReference } from "./tokens.js"

const definition = z.object({
  name: z.string().min(1),
  enabled: z.literal(true),
  transport: z.enum(["http", "stdio"]),
  authType: z.enum(["none", "bearer", "oauth"]),
  catalogId: z.string().optional(),
  url: z.string().optional(),
  bearerToken: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  oauthCredential: z.unknown().optional()
})

type Definition = z.infer<typeof definition>

export interface RunnerPluginAccount extends PluginAccount {
  readonly credential: CredentialReference
  readonly label: string
}

export interface BundledAccountPlugin {
  readonly catalogId: string
  readonly name: string
  readonly enabled: boolean
  readonly spec: PluginAccountSpec
}

export interface RunnerPlugin extends Definition {
  readonly id: string
  readonly description?: string | undefined
  readonly auth: "none" | "fields" | "oauth2" | "mcpOAuth"
  readonly accountSpec: PluginAccountSpec | undefined
  readonly accountUrl: string | undefined
  readonly accounts: readonly RunnerPluginAccount[]
}

export const enabledPlugins = async (
  environment: MachineEnvironment,
  userId: string,
  deviceId: string
): Promise<RunnerPlugin[]> => {
  const [servers, overlays] = await Promise.all([
    environment.entries("mcps"),
    environment.entries("mcp-overlays")
  ])
  const disabled = disabledNames(overlays, deviceId)
  const plugins = servers.flatMap((entry) => enabledServer(entry, disabled))
  let accounts: readonly RunnerPluginAccount[] = []
  if (plugins.some((plugin) => metadata(plugin)?.accountSpec))
    accounts = pluginAccounts(await environment.entries("plugin-accounts")).filter(
      (account) => account.status === "ok"
    )

  return plugins.map((plugin) => {
    const entry = metadata(plugin)
    const accountSpec = entry?.accountSpec
    const auth = authentication(plugin, accountSpec)
    return {
      ...plugin,
      id: serverId(userId, plugin),
      description: entry?.description,
      auth,
      accountSpec,
      accountUrl: entry?.accountUrl,
      accounts: accounts.filter(
        (account) => accountSpec && account.plugin === plugin.catalogId && account.method === auth
      )
    }
  })
}

export const pluginByName = (plugins: readonly RunnerPlugin[], name: string): RunnerPlugin => {
  const wanted = name.toLowerCase()
  const byId = plugins.find((plugin) => plugin.id === wanted)
  if (byId) return byId

  const matches = plugins.filter(
    (plugin) => plugin.name.toLowerCase() === wanted || plugin.catalogId?.toLowerCase() === wanted
  )
  if (matches.length > 1) throw new SandboxFailure(400, "Use a plugin ID from plugins.search")
  if (!matches[0]) throw new SandboxFailure(404, "No such enabled plugin")
  return matches[0]
}

export const bundledAccountPlugin = async (
  environment: MachineEnvironment,
  name: string
): Promise<BundledAccountPlugin> => {
  const entry = (await environment.entries("mcps")).find(
    (item) => item.key === name && !item.deleted
  )
  const parsed = bundledDefinition.safeParse(entry?.value)
  if (!parsed.success || parsed.data.name !== name) throw missingBundle()
  const { catalogId, enabled } = parsed.data
  const spec = catalog.get(catalogId)?.accountSpec
  if (!spec || !trustedBundle(parsed.data)) throw missingBundle()
  return { name, catalogId, enabled, spec }
}

export const pluginAccounts = (entries: readonly SyncEntryRecord[]) =>
  entries.flatMap(liveAccount).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))

const missingBundle = () => new SandboxFailure(404, "No such installed bundled plugin")

const bundledDefinition = z.object({
  name: z.string(),
  catalogId: z.string(),
  enabled: z.boolean(),
  transport: z.literal("stdio"),
  command: z.literal("codevisor-plugin"),
  args: z.tuple([z.string()]),
  authType: z.literal("none"),
  env: z.strictObject({}).optional(),
  headers: z.strictObject({}).optional(),
  url: z.never().optional(),
  bearerToken: z.never().optional(),
  oauthCredential: z.null().optional()
})

const trustedBundle = ({ catalogId, args }: z.infer<typeof bundledDefinition>) =>
  args[0] === catalogId && bundledIds.has(catalogId)

const enabledServer = (entry: SyncEntryRecord, disabled: ReadonlySet<string>) => {
  if (entry.deleted || disabled.has(entry.key)) return []
  const parsed = definition.safeParse(entry.value)
  if (!parsed.success || parsed.data.name !== entry.key) return []
  if (parsed.data.transport === "stdio" && metadata(parsed.data)?.accountSpec) {
    const local = bundledDefinition.safeParse(entry.value)
    if (!local.success || !trustedBundle(local.data)) return []
  }
  return [parsed.data]
}

const disabledNames = (entries: readonly SyncEntryRecord[], deviceId: string) => {
  const prefix = "enable|" + deviceId + "|"
  return new Set(
    entries.flatMap(({ key, value, deleted }) => {
      if (deleted || !key.startsWith(prefix)) return []
      if (!disabledOverlay.safeParse(value).success) return []
      return [key.slice(prefix.length)]
    })
  )
}

const disabledOverlay = z.object({ enabled: z.literal(false) })

const serverId = (userId: string, plugin: Definition) => {
  const identity = [userId, plugin.name, plugin.catalogId, plugin.transport, plugin.url]
  const digest = createHash("sha256").update(JSON.stringify(identity)).digest()
  digest[6] = (digest[6]! & 0x0f) | 0x80
  digest[8] = (digest[8]! & 0x3f) | 0x80
  const hex = digest.subarray(0, 16).toString("hex")
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join("-")
}

const catalogEntry = z
  .object({
    name: z.string(),
    description: z.string().optional(),
    remotes: z.array(z.object({ type: z.string(), url: z.string() })).optional(),
    _meta: z
      .object({
        "dev.codevisor/plugin": z
          .object({
            bundled: z.string().optional(),
            accounts: z.unknown().optional()
          })
          .optional()
      })
      .optional()
  })
  .transform((entry) => {
    const meta = entry._meta?.["dev.codevisor/plugin"]
    const remote = entry.remotes?.find(({ type }) => type === "streamable-http")
    let accountUrl: string | undefined
    if (meta?.bundled === undefined && remote) accountUrl = new URL(remote.url).href
    let accountSpec: PluginAccountSpec | undefined
    if (meta?.accounts !== undefined)
      accountSpec = Schema.decodeUnknownSync(PluginAccountSpec)(meta.accounts)
    return { name: entry.name, description: entry.description, accountSpec, accountUrl }
  })

const catalog = new Map(
  [...bundled.popular.servers.map(({ server }) => server), ...bundled.firstParty]
    .map((server) => catalogEntry.parse(server))
    .map((entry) => [entry.name, entry])
)

const bundledIds = new Set(
  bundled.firstParty
    .filter((server) => server._meta["dev.codevisor/plugin"].bundled)
    .map(({ name }) => name)
)

const metadata = (plugin: Definition) => catalog.get(plugin.catalogId ?? "")

const authentication = (
  plugin: Definition,
  spec: PluginAccountSpec | undefined
): RunnerPlugin["auth"] => {
  if (spec) return spec.oauth ? "oauth2" : "fields"
  return plugin.authType === "oauth" ? "mcpOAuth" : "none"
}

const decodeAccount = Schema.decodeUnknownOption(
  Schema.Struct({ ...PluginAccount.fields, credential: Schema.Unknown })
)

const liveAccount = ({ key, value, deleted }: SyncEntryRecord): RunnerPluginAccount[] => {
  if (deleted) return []
  const decoded = decodeAccount(value)
  if (decoded._tag === "None") return []
  const account = decoded.value
  if (!key || account.id !== key) return []

  const credential = credentialPointer(account.credential)
  if (!credential || !("key" in credential)) return []
  const label = account.label ?? account.identity ?? account.id
  return [{ ...account, credential, label }]
}
