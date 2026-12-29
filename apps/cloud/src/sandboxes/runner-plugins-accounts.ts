import {
  ACCOUNT_ARGUMENT,
  pluginToolCall,
  type PluginAccountSource
} from "@codevisor/mcp/plugin-accounts"
import type { Tool } from "@modelcontextprotocol/client"

import { accountFields, PluginSignInRequired, requireAccountGrant } from "./runner-plugins-auth.js"
import type { RunnerPlugin, RunnerPluginAccount } from "./runner-plugins-catalog.js"
import { pluginUrl } from "./runner-plugins-fetch.js"
import type { IssueCredential } from "./runner-plugins-transport.js"

export class InvalidPluginAccount extends Error {}

export const requireAccountEndpoint = (plugin: RunnerPlugin, url: URL) => {
  if (!plugin.accountSpec) return
  const trusted = plugin.accountUrl && pluginUrl(plugin.accountUrl).href === url.href
  if (!trusted || !plugin.accounts.length) throw new PluginSignInRequired()
}

export const pluginAccountSource = (
  plugin: RunnerPlugin,
  issue: IssueCredential
): PluginAccountSource | undefined => {
  const spec = plugin.accountSpec
  if (!spec) return undefined

  return {
    list: async () => plugin.accounts.map(({ id, label }) => ({ id, label })),
    meta: async (serverId, accountId) => {
      const account = plugin.accounts.find(({ id }) => id === accountId)
      if (serverId !== plugin.id || !account) throw new PluginSignInRequired()
      const bundle = await issue(account.credential, (grant) =>
        requireAccountGrant(grant, account, spec)
      )
      const fields = accountFields(spec, account, bundle)
      return {
        id: account.id,
        label: account.label,
        identity: account.identity,
        fields,
        ...(spec.oauth && { accessToken: bundle.accessToken })
      }
    }
  }
}

export const toolCall = async (
  accounts: PluginAccountSource | undefined,
  plugin: RunnerPlugin,
  tool: Tool,
  input: Record<string, unknown>
) => {
  if (accounts) requireUnambiguousSelection(plugin.accounts, tool, input)
  const call = await pluginToolCall(accounts, plugin, tool, input)
  if (accounts && !call.meta) throw new PluginSignInRequired()
  return { name: tool.name, arguments: call.arguments, ...(call.meta && { _meta: call.meta }) }
}

const requireUnambiguousSelection = (
  accounts: readonly RunnerPluginAccount[],
  tool: Tool,
  input: Record<string, unknown>
) => {
  if (ACCOUNT_ARGUMENT in (tool.inputSchema.properties ?? {})) return
  const selected = input[ACCOUNT_ARGUMENT]
  if (selected === undefined) return
  const matches = accounts.filter(({ label }) => label === selected)
  if (accounts.length < 2 || matches.length !== 1) throw new InvalidPluginAccount()
}
