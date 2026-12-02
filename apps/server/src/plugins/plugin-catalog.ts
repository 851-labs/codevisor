import type { PluginCatalogEntry } from "@codevisor/api"
import type { McpCatalogResolver } from "@codevisor/mcp"
import {
  makeCatalog,
  registryServersOf,
  type PluginCatalog as CatalogSource
} from "@codevisor/plugins"

export interface PluginCatalog {
  readonly entries: () => ReadonlyArray<PluginCatalogEntry>
  readonly entry: (id: string) => PluginCatalogEntry | undefined
  readonly search: (query: string | undefined) => ReadonlyArray<PluginCatalogEntry>
  readonly browse: (query: string | undefined) => Promise<ReadonlyArray<PluginCatalogEntry>>
  readonly browsable: (id: string) => Promise<PluginCatalogEntry | undefined>
  readonly refreshPublished: (cloudUrl: string | undefined) => Promise<void>
  readonly resolver: McpCatalogResolver
}

export interface PluginCatalogOptions {
  readonly dev: boolean
  readonly execPath: string
  readonly fetch?: (input: string, init?: RequestInit) => Promise<Response>
  readonly moduleDirectory?: string
  readonly enabledFlags?: () => Promise<ReadonlySet<string>>
}

export const makePluginCatalog = (options: PluginCatalogOptions): PluginCatalog => {
  const source: CatalogSource = makeCatalog({
    dev: options.dev,
    execPath: options.execPath,
    ...(options.moduleDirectory === undefined ? {} : { moduleDirectory: options.moduleDirectory })
  })
  const enabledFlags = options.enabledFlags ?? noFlags
  return {
    entries: source.entries,
    entry: source.entry,
    search: source.search,
    browse: async (query) => {
      const enabled = await enabledFlags()
      return source.search(query).filter((entry) => offered(source, entry, enabled))
    },
    browsable: async (id) => {
      const entry = source.entry(id)
      if (entry === undefined || !offered(source, entry, await enabledFlags())) return undefined
      return entry
    },
    refreshPublished: async (cloudUrl) => {
      if (cloudUrl === undefined) return
      const servers = registryServersOf(
        await publishedCatalog(cloudUrl, options.fetch ?? ((input, init) => fetch(input, init)))
      )
      if (servers.length > 0) source.publish(servers)
    },
    resolver: { launch: source.bundledLaunch, oauthClient: source.oauthClient }
  }
}

export const isDevInstance = (env: NodeJS.ProcessEnv): boolean =>
  env.CODEVISOR_DEV_INSTANCE_ID !== undefined

const publishedCatalog = async (
  cloudUrl: string,
  request: NonNullable<PluginCatalogOptions["fetch"]>
): Promise<unknown> => {
  const response = await request(new URL("/v0/servers", cloudUrl).href, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(8_000)
  }).catch(() => undefined)
  if (response?.ok !== true) return undefined
  return response.json().catch(() => undefined)
}

export const catalogRefreshMs = 60 * 60_000

export const startCatalogRefresh = (
  catalog: PluginCatalog,
  cloudUrl: () => string | undefined
): (() => void) => {
  const refresh = () => {
    void catalog.refreshPublished(cloudUrl()).catch(() => undefined)
  }
  refresh()
  const timer = setInterval(refresh, catalogRefreshMs)
  timer.unref()
  return () => clearInterval(timer)
}

const noFlags = async (): Promise<ReadonlySet<string>> => new Set()

const offered = (
  source: CatalogSource,
  entry: PluginCatalogEntry,
  enabled: ReadonlySet<string>
): boolean => flagAllows(entry, enabled) && !replacementOffered(source, entry, enabled)

const replacementOffered = (
  source: CatalogSource,
  entry: PluginCatalogEntry,
  enabled: ReadonlySet<string>,
  visited: ReadonlySet<string> = new Set([entry.id])
): boolean => {
  const replacement = source.entry(source.replacedBy(entry.id) ?? "")
  if (replacement === undefined || visited.has(replacement.id)) return false
  if (flagAllows(replacement, enabled)) return true

  return replacementOffered(source, replacement, enabled, new Set([...visited, replacement.id]))
}

const flagAllows = (entry: PluginCatalogEntry, enabled: ReadonlySet<string>): boolean =>
  entry.featureFlag === undefined || enabled.has(entry.featureFlag)
