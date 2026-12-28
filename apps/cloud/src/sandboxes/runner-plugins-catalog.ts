import { createHash } from "node:crypto"

import type { SyncEntryRecord } from "@codevisor/sync/entries"
import { z } from "zod"

import bundled from "../generated/plugin-catalog.json"
import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"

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

export interface RunnerPlugin extends Definition {
  readonly id: string
  readonly description?: string | undefined
  readonly auth: "none" | "fields" | "oauth2" | "mcpOAuth"
  readonly accounts: readonly string[]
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
  let accounts: readonly SyncEntryRecord[] = []
  if (plugins.some((plugin) => accountSpec(plugin) !== undefined))
    accounts = await environment.entries("plugin-accounts")

  return plugins.map((plugin) => ({
    ...plugin,
    id: serverId(userId, plugin),
    description: metadata(plugin)?.description,
    auth: authentication(plugin),
    accounts: labelsFor(plugin, accounts)
  }))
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

const enabledServer = (entry: SyncEntryRecord, disabled: ReadonlySet<string>) => {
  if (entry.deleted || disabled.has(entry.key)) return []
  const parsed = definition.safeParse(entry.value)
  if (!parsed.success || parsed.data.name !== entry.key) return []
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

const catalogEntry = z.object({
  name: z.string(),
  description: z.string().optional(),
  _meta: z
    .object({
      "dev.codevisor/plugin": z
        .object({
          accounts: z.object({ oauth: z.unknown().optional() }).optional()
        })
        .optional()
    })
    .optional()
})

const catalog = new Map(
  [...bundled.firstParty, ...bundled.popular.servers.map(({ server }) => server)]
    .map((server) => catalogEntry.parse(server))
    .map((entry) => [entry.name, entry])
)

const metadata = (plugin: Definition) => catalog.get(plugin.catalogId ?? "")

const accountSpec = (plugin: Definition) =>
  metadata(plugin)?._meta?.["dev.codevisor/plugin"]?.accounts

const authentication = (plugin: Definition): RunnerPlugin["auth"] => {
  const spec = accountSpec(plugin)
  if (spec) return spec.oauth ? "oauth2" : "fields"
  return plugin.authType === "oauth" ? "mcpOAuth" : "none"
}

const accountLabel = z.object({
  plugin: z.string(),
  id: z.string(),
  label: z.string().optional(),
  identity: z.string().optional(),
  status: z.literal("ok"),
  createdAt: z.string()
})

const labelsFor = (plugin: Definition, entries: readonly SyncEntryRecord[]) => {
  if (!accountSpec(plugin)) return []
  return entries
    .flatMap(({ key, value, deleted }) => {
      if (deleted) return []
      const account = accountLabel.safeParse(value)
      if (!account.success || account.data.id !== key || account.data.plugin !== plugin.catalogId)
        return []
      return [account.data]
    })
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(({ label, identity, id }) => label ?? identity ?? id)
}
