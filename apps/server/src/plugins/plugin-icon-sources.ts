import type { PluginCatalogEntry } from "@codevisor/api"

import type { McpIconSources, PluginIconSources } from "../infra/tool-icons.js"
import type { PluginCatalog } from "./plugin-catalog.js"

type InstalledIconSources = (
  id: string
) => Promise<(McpIconSources & { readonly catalogId?: string }) | undefined>

type CatalogLookup = Pick<PluginCatalog, "entry">

export const pluginIconSources =
  (installed: InstalledIconSources | undefined, catalog: CatalogLookup) =>
  async (id: string): Promise<PluginIconSources | undefined> => {
    const sources = await installed?.(id)
    if (sources !== undefined && ownsIcon(sources)) return sources

    const listed = catalog.entry(sources?.catalogId ?? id)
    if (listed === undefined) return sources

    return catalogIconSources(listed)
  }

const ownsIcon = (sources: McpIconSources): boolean =>
  sources.url !== undefined || sources.icons !== undefined

const catalogIconSources = (entry: PluginCatalogEntry): PluginIconSources => {
  if (entry.url === undefined && entry.iconUrl !== undefined) {
    return { catalogIconUrl: entry.iconUrl }
  }

  return {
    ...(entry.url === undefined ? {} : { url: entry.url }),
    ...(entry.iconUrl === undefined ? {} : { icons: [{ src: entry.iconUrl }] }),
    ...(entry.docsUrl === undefined ? {} : { websiteUrl: entry.docsUrl })
  }
}
