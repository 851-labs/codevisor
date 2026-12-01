import type { McpManager } from "@codevisor/mcp"

import type { PluginAccounts } from "./accounts/plugin-accounts.js"
import type { PluginCatalog } from "./plugin-catalog.js"

export const retiredPluginIds: ReadonlyArray<string> = ["dev.codevisor/gmail"]

export interface RetiredPluginsDeps {
  readonly mcp: Pick<McpManager, "list" | "remove">
  readonly accounts: Pick<PluginAccounts, "removePlugin">
  readonly catalog: Pick<PluginCatalog, "entry">
  readonly retired?: ReadonlyArray<string>
}

export const removeRetiredPlugins = async (deps: RetiredPluginsDeps): Promise<void> => {
  for (const id of deps.retired ?? retiredPluginIds) {
    if (deps.catalog.entry(id) !== undefined) continue

    const installed = (await deps.mcp.list()).filter((server) => server.catalogId === id)
    for (const server of installed) {
      await deps.accounts.removePlugin(id, server.id)
      await deps.mcp.remove(server.id)
    }
    await deps.accounts.removePlugin(id)
  }
}
