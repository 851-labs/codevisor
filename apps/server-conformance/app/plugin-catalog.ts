import { join } from "node:path"

import {
  makePluginCatalog as makeRealCatalog,
  type PluginCatalog,
  type PluginCatalogOptions
} from "@codevisor/server/src/plugins/plugin-catalog.js"

export * from "@codevisor/server/src/plugins/plugin-catalog.js"

const known = new WeakMap<PluginCatalog, PluginCatalogOptions>()
const repositoryModules = join(import.meta.dirname, "../../../packages/plugins/dist/catalog")

export const makePluginCatalog = (options: PluginCatalogOptions): PluginCatalog => {
  const catalog = makeRealCatalog(options)
  known.set(catalog, options)
  return catalog
}

export const pluginSettings = (catalog: PluginCatalog | undefined) => {
  const options = catalog && known.get(catalog)
  if (options === undefined) return {}
  return {
    pluginsFolder: join(options.moduleDirectory ?? repositoryModules, "../../../..", "plugins"),
    nodeProgram: options.execPath,
    showsDevPlugins: options.dev
  }
}
