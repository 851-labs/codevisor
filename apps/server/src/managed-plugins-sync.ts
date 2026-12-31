import {
  FEATURE_FLAGS_NAMESPACE,
  PluginAccount,
  SyncDocument,
  type McpServer
} from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import { credentialPointer, isCloudCredential } from "@codevisor/harness-manager"
import { CATALOG_STDIO_COMMAND, type McpManager } from "@codevisor/mcp"
import type { SyncEntryRecord } from "@codevisor/sync"
import { Effect, Schema } from "effect"

import { MCPS_SYNC_NAMESPACE, reconcileMcps } from "./infra/config-sync.js"
import {
  fingerprint,
  parseSyncedValue,
  syncedValue,
  withCredential,
  type SyncedMcpValue
} from "./infra/mcp-sync-values.js"
import { openSyncStamps } from "./infra/sync-ledger.js"
import type { MachinePlugins } from "./machine-plugins.js"
import { PLUGIN_ACCOUNTS_NAMESPACE } from "./plugins/accounts/plugin-account-store.js"
import type { PluginCatalog } from "./plugins/plugin-catalog.js"
import type { CloudServerControl } from "./server-context-types.js"
import { field } from "./unknown-values.js"

export interface ManagedPluginSyncOptions extends MachinePlugins {
  readonly db: CodevisorDatabaseService
  readonly serverId: string
  readonly sandboxId: string | undefined
  readonly request: NonNullable<CloudServerControl["machineRequest"]>
}

export interface ManagedPluginSync {
  readonly refresh: () => Promise<void>
  readonly close: () => Promise<void>
}

interface Snapshot {
  readonly servers: ReadonlyMap<string, SyncedMcpValue>
  readonly accounts: ReadonlyMap<string, unknown>
  readonly flags?: ReadonlyMap<string, unknown>
}

const emptySnapshot: Snapshot = { servers: new Map(), accounts: new Map() }
const appliedNamespace = "local.mcps-applied"

export const makeManagedPluginSync = (options: ManagedPluginSyncOptions): ManagedPluginSync => {
  const lifetime = new AbortController()
  const rejected = new Set<string>()
  let pending = Promise.resolve()

  const refresh = (): Promise<void> => {
    const next = pending.then(async () => {
      if (lifetime.signal.aborted || options.sandboxId === undefined) return
      const snapshot = await fetchSnapshot(options, options.sandboxId, lifetime.signal, rejected)
      if (lifetime.signal.aborted) return
      await applySnapshot(options, snapshot)
    })
    pending = next.catch(() => undefined)
    return next
  }

  const unsubscribe = options.pluginPlatform.onCredentialRejected((id) => {
    if (rejected.has(id)) return
    rejected.add(id)
    void refresh().catch(() => console.error("Could not refresh revoked plugin credentials"))
  })

  return {
    refresh,
    close: async () => {
      unsubscribe()
      lifetime.abort()
      await pending
    }
  }
}

const fetchSnapshot = async (
  options: ManagedPluginSyncOptions,
  sandboxId: string,
  signal: AbortSignal,
  rejected: Set<string>
): Promise<Snapshot> => {
  const { request, pluginCatalog } = options
  const path = `/api/machine/sandboxes/${encodeURIComponent(sandboxId)}/environment?include=${FEATURE_FLAGS_NAMESPACE}`
  try {
    const response = await request("GET", path, undefined, signal)
    return readSnapshot(response, pluginCatalog, rejected)
  } catch (cause) {
    if (signal.aborted) return emptySnapshot
    const status = field(cause, "status")
    if (status === 403 || status === 409) return emptySnapshot

    await applySnapshot(options, emptySnapshot)
    throw cause
  }
}

const environmentEntries = (raw: unknown) => {
  const decoded = decodeEnvironment(raw)
  if (decoded._tag === "None") throw new Error("Invalid Cloud plugin environment")

  const { namespaces } = decoded.value
  const definitions = namespaces.find((document) => document.namespace === MCPS_SYNC_NAMESPACE)
  const linked = namespaces.find((document) => document.namespace === PLUGIN_ACCOUNTS_NAMESPACE)
  if (!definitions || !linked)
    throw new Error("Expected plugin definitions and accounts from Cloud")
  const flags = namespaces.find((document) => document.namespace === FEATURE_FLAGS_NAMESPACE)
  return { definitions: definitions.entries, linked: linked.entries, flags: flags?.entries }
}

const readSnapshot = (raw: unknown, catalog: PluginCatalog, rejected: Set<string>): Snapshot => {
  const { definitions, linked, flags } = environmentEntries(raw)
  const servers = new Map<string, SyncedMcpValue>()
  const plugins = new Set<string>()
  const credentials = new Set<string>()
  for (const entry of definitions) {
    const server = managedServer(entry, catalog)
    if (server === undefined) continue
    if (server.catalogId && catalog.entry(server.catalogId)?.accounts) plugins.add(server.catalogId)
    const id = server.oauthCredential?.id
    if (id !== undefined) credentials.add(id)
    if (id !== undefined && rejected.has(id)) servers.set(entry.key, withCredential(server, null))
    else servers.set(entry.key, server)
  }

  const accounts = new Map<string, unknown>()
  for (const entry of linked) {
    const account = managedAccount(entry, plugins)
    if (account === undefined) continue
    credentials.add(account.credential.id)
    if (!rejected.has(account.credential.id)) accounts.set(entry.key, account)
  }
  for (const id of rejected) {
    if (!credentials.has(id)) rejected.delete(id)
  }
  if (flags === undefined) return { servers, accounts }
  return { servers, accounts, flags: currentValues(flags) }
}

const currentValues = (entries: ReadonlyArray<SyncEntryRecord>): ReadonlyMap<string, unknown> =>
  new Map(entries.filter((entry) => !entry.deleted).map(({ key, value }) => [key, value]))

const managedServer = (
  entry: SyncEntryRecord,
  catalog: PluginCatalog
): SyncedMcpValue | undefined => {
  if (entry.deleted) return undefined
  const server = parseSyncedValue(entry.value)
  if (!server?.enabled || !entry.key || entry.key.trim() !== entry.key) return undefined
  if (server.name !== entry.key) return undefined

  if (server.transport === "stdio") return bundledServer(server, catalog)
  if (server.command !== undefined || !server.url || !URL.canParse(server.url)) return undefined
  const url = new URL(server.url)
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return undefined
  const known = catalog.entry(server.catalogId ?? server.name)
  if (known && (known.install.kind !== "remote" || new URL(known.install.url).href !== url.href))
    return undefined
  if (server.authType !== "oauth") return server
  if (server.bearerToken !== undefined) return undefined

  const pointer = server.oauthCredential
  if (pointer && !isCloudCredential(pointer)) return undefined
  return withCredential(server, pointer ?? null)
}

const bundledServer = (
  server: SyncedMcpValue,
  catalog: PluginCatalog
): SyncedMcpValue | undefined => {
  const { catalogId, command, authType, name, enabled, catalogVersion } = server
  if (!catalogId || command !== CATALOG_STDIO_COMMAND || authType !== "none") return undefined
  if (catalog.entry(catalogId)?.install.kind !== "bundled") return undefined
  if (catalog.resolver.launch(catalogId)?.transport !== "stdio") return undefined
  return {
    name,
    catalogId,
    catalogVersion,
    enabled,
    transport: "stdio",
    command,
    args: [catalogId],
    authType
  }
}

const managedAccount = (entry: SyncEntryRecord, plugins: ReadonlySet<string>) => {
  if (entry.deleted) return undefined
  const account = decodeAccount(entry.value)
  if (account._tag === "None") return undefined
  const { id, status, plugin } = account.value
  if (id !== entry.key || status !== "ok" || !plugins.has(plugin)) return undefined

  const credential = credentialPointer(account.value.credential)
  if (!credential || !isCloudCredential(credential)) return undefined
  return { ...account.value, credential }
}

const applySnapshot = async (
  options: ManagedPluginSyncOptions,
  snapshot: Snapshot
): Promise<void> => {
  const { db } = options
  const applied = await installedFingerprints(options.mcp, snapshot.servers)
  await Effect.runPromise(
    db.writeTogether(() => {
      replaceNamespace(options, PLUGIN_ACCOUNTS_NAMESPACE, snapshot.accounts)
      replaceNamespace(options, MCPS_SYNC_NAMESPACE, snapshot.servers)
      replaceNamespace(options, appliedNamespace, applied)
      if (snapshot.flags) replaceNamespace(options, FEATURE_FLAGS_NAMESPACE, snapshot.flags)
    })
  )
  await reconcileMcps(options)
}

const installedFingerprints = async (
  mcp: McpManager,
  servers: Snapshot["servers"]
): Promise<ReadonlyMap<string, string>> => {
  const applied = new Map<string, string>()
  for (const server of await mcp.list()) {
    if (server.kind !== "managed") continue
    const wanted = servers.get(server.name)
    const credential = await mcp.oauthCredential(server.id)
    const localCredential = credential && !isCloudCredential(credential)
    if (!wanted || localCredential || needsReinstall(server, wanted)) {
      await mcp.remove(server.id)
      continue
    }

    const value = syncedValue(server, await mcp.staticSecrets(server.id))
    applied.set(server.name, fingerprint(withCredential(value, credential)))
  }
  return applied
}

const needsReinstall = (server: McpServer, wanted: SyncedMcpValue): boolean =>
  server.transport !== wanted.transport ||
  server.command !== wanted.command ||
  server.catalogId !== wanted.catalogId ||
  server.catalogVersion !== wanted.catalogVersion ||
  server.authType !== wanted.authType ||
  server.oauthScope !== wanted.oauthScope

const replaceNamespace = (
  options: ManagedPluginSyncOptions,
  namespace: string,
  incoming: ReadonlyMap<string, unknown>
): void => {
  const { db } = options
  const previous = Effect.runSync(db.getSyncEntries(namespace))
  const stamps = openSyncStamps(options, previous)
  const entries = Array.from(incoming, ([key, value]) => stamps.entry(key, value))
  for (const entry of previous) {
    if (!entry.deleted && !incoming.has(entry.key)) entries.push(stamps.tombstone(entry.key))
  }
  Effect.runSync(db.mergeSyncEntries(namespace, entries))
}

const decodeEnvironment = Schema.decodeUnknownOption(
  Schema.Struct({ namespaces: Schema.Array(SyncDocument) })
)
const decodeAccount = Schema.decodeUnknownOption(
  Schema.Struct({ ...PluginAccount.fields, credential: Schema.Unknown })
)
