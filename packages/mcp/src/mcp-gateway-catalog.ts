import { isExternalClientKey, parseRemoteSessionKey } from "@codevisor/api"
import {
  CODEVISOR_BOT_TOOL_NAMES,
  feedToolDefinitions,
  iosToolDefinitions,
  codevisorToolName,
  type AutomationToolProvider
} from "@codevisor/automation"
import type { Tool } from "@modelcontextprotocol/server"

import { feedEnabled } from "./feed-gate.js"
import {
  BUILTIN_CAPABILITIES,
  FEED_CAPABILITY,
  gatewayInstructions
} from "./gateway-descriptions.js"
import { searchGatewayCatalog } from "./gateway-search.js"
import { automationSkills } from "./mcp-automation-builtins.js"
import {
  executeSkill,
  packagedSkill,
  skillEntries,
  skillsToolDescription,
  type BuiltinSkill
} from "./mcp-gateway-skills.js"
import type { McpManagerConfig } from "./mcp-manager-types.js"
import { withAccountArguments } from "./mcp-plugin-accounts.js"
import { toolVisibleTo } from "./mcp-plugin-apps.js"
import { makePluginSkillReader, pluginSkillEntries } from "./mcp-plugin-skills.js"
import { run, type UpstreamConnection } from "./mcp-support.js"

export { executeToolDescription, type ExternalClient } from "./gateway-descriptions.js"

export interface CatalogServer {
  readonly id: string
  readonly name: string
}

export interface GatewayInventory {
  readonly description: string
  readonly instructions: string | undefined
  readonly skillsDescription: string
}

export interface GatewayCatalogDeps {
  readonly automationProviders: Map<string, AutomationToolProvider>
  readonly config: McpManagerConfig
  readonly connectUpstream: (id: string) => Promise<UpstreamConnection>
  readonly isSuppressed: (name: string) => boolean
}

const INTEGRATION_LIMIT = 40

const withServer = (path: string, servers: ReadonlyArray<{ readonly id: string }>): string => {
  const first = path.split(".")[0]
  return servers.some((server) => server.id === first) ? path : `codevisor.${path}`
}

export const makeGatewayCatalog = (deps: GatewayCatalogDeps) => {
  const { automationProviders, config, connectUpstream, isSuppressed } = deps

  const enabledServers = async (projectId?: string, sessionId?: string) =>
    (await run(config.db.resolveMcpServers(projectId, sessionId))).filter(
      (server) => server.enabled && !isSuppressed(server.name)
    )

  const integrationInventory = async (
    projectId?: string,
    sessionId?: string
  ): Promise<GatewayInventory> => {
    const { enabled, hasFeed, skills, plugins } = await sessionCatalog(projectId, sessionId)
    const instructions = gatewayInstructions(plugins.map((skill) => skill.name))
    const description = integrationDescription(enabled, hasFeed, instructions)
    return { description, instructions, skillsDescription: skillsToolDescription(skills) }
  }

  const builtinSkills: ReadonlyArray<BuiltinSkill> = [
    executeSkill,
    ...automationSkills(),
    ...(config.packagedSkills ?? []).map((skill) =>
      packagedSkill({
        name: skill.name,
        path: () => skill.path,
        summary: skill.summary,
        composer: skill.composer
      })
    )
  ]

  const isBotChat = async (sessionId: string | undefined): Promise<boolean> => {
    if (sessionId === undefined) return false
    const bot = await run(config.db.findBotOwning({ sessionId })).catch(() => undefined)
    return bot?.sessionId.toLowerCase() === sessionId.toLowerCase()
  }

  const hiddenCodevisorTools = async (sessionId: string): Promise<ReadonlySet<string>> => {
    if (await isBotChat(sessionId)) return new Set()
    return CODEVISOR_BOT_TOOL_NAMES
  }

  const iosAvailable = async (id?: string) =>
    isLocalChat(id) && (await config.ios?.enabled()) === true

  const feedAvailable = async (id?: string) => isLocalChat(id) && (await feedEnabled(config.feed))

  const providerTools = async (
    provider: AutomationToolProvider,
    sessionId: string | undefined
  ): Promise<ReadonlyArray<Tool>> => {
    if (provider.id !== "codevisor" || sessionId === undefined) return provider.tools
    const hidden = await hiddenCodevisorTools(sessionId)
    const tools = provider.tools.filter((tool) => !hidden.has(tool.name))
    if (await feedAvailable(sessionId)) tools.push(...feedToolDefinitions)
    if (await iosAvailable(sessionId)) tools.push(...iosToolDefinitions)
    return tools
  }

  const pluginSkillReader = makePluginSkillReader({ accounts: config.accounts, connectUpstream })

  const sessionCatalog = async (projectId?: string, sessionId?: string) => {
    const enabled = await enabledServers(projectId, sessionId)
    const enabledIds = new Set(enabled.map((server) => server.id))
    if (enabledIds.has("codevisor") && (await isBotChat(sessionId))) {
      enabledIds.add("bot")
    }
    if (enabledIds.has("codevisor") && (await feedAvailable(sessionId))) enabledIds.add("feed")
    if (enabledIds.has("codevisor") && (await iosAvailable(sessionId)))
      enabledIds.add("iosDistribution")
    const saved = await skillEntries(builtinSkills, { enabledIds }, config.skillSource)
    const plugins = pluginSkillEntries(enabled, pluginSkillReader)
    const hasFeed = enabledIds.has("feed")
    return { enabled, hasFeed, plugins, skills: [...saved, ...plugins] }
  }

  const sessionSkills = async (projectId?: string, sessionId?: string) =>
    (await sessionCatalog(projectId, sessionId)).skills

  const upstreamTools = async (server: CatalogServer): Promise<ReadonlyArray<Tool>> => {
    const tools = (await connectUpstream(server.id)).tools.filter((tool) =>
      toolVisibleTo(tool, "model")
    )
    return withAccountArguments(config.accounts, server, tools)
  }

  const allTools = async (
    projectId?: string,
    sessionId?: string
  ): Promise<ReadonlyArray<{ server: CatalogServer; tool: Tool }>> => {
    const enabled = await enabledServers(projectId, sessionId)
    const results = await Promise.allSettled(
      enabled.map(async (server) => {
        const provider = automationProviders.get(server.id)
        if (provider === undefined) return { server, tools: await upstreamTools(server) }
        return { server, tools: await providerTools(provider, sessionId) }
      })
    )
    return results.flatMap((result) =>
      result.status === "fulfilled"
        ? result.value.tools.map((tool) => ({ server: result.value.server, tool }))
        : []
    )
  }

  const gatewayServerAllowed = async (
    serverId: string,
    projectId?: string,
    sessionId?: string
  ): Promise<boolean> =>
    (await run(config.db.resolveMcpServers(projectId, sessionId))).some(
      (candidate) => candidate.id === serverId && candidate.enabled && !isSuppressed(candidate.name)
    )

  const searchCatalog = async (
    projectId: string | undefined,
    sessionId: string | undefined,
    text: string,
    limit = 12
  ) => {
    const enabledIds = new Set(
      (await enabledServers(projectId, sessionId)).map((server) => server.id)
    )
    return searchGatewayCatalog(
      text,
      limit,
      enabledIds,
      await allTools(projectId, sessionId),
      await sessionSkills(projectId, sessionId)
    )
  }

  const describeCatalogPath = async (
    projectId: string | undefined,
    sessionId: string | undefined,
    path: string
  ): Promise<Tool> => {
    const servers = await enabledServers(projectId, sessionId)
    const qualified = withServer(path, servers)
    const separator = qualified.indexOf(".")
    if (separator <= 0 || separator === qualified.length - 1)
      throw new Error(`Invalid tool path: ${path}`)
    const serverId = qualified.slice(0, separator)
    const requested = qualified.slice(separator + 1)
    const toolName = serverId === "codevisor" ? codevisorToolName(requested) : requested
    const server = servers.find((candidate) => candidate.id === serverId)
    if (server === undefined) throw new Error("Tool server is disabled for this session")
    const provider = automationProviders.get(serverId)
    let serverTools: ReadonlyArray<Tool>
    if (provider === undefined) serverTools = await upstreamTools(server)
    else serverTools = await providerTools(provider, sessionId)
    const definition = serverTools.find((candidate) => candidate.name === toolName)
    if (definition === undefined) throw new Error(`Tool not found: ${path}`)
    return definition
  }

  return {
    allTools,
    describeCatalogPath,
    gatewayServerAllowed,
    integrationInventory,
    searchCatalog,
    sessionSkills
  }
}

const isLocalChat = (id: string | undefined): boolean =>
  id !== undefined && !isExternalClientKey(id) && parseRemoteSessionKey(id) === undefined

const integrationDescription = (
  enabled: ReadonlyArray<CatalogServer>,
  hasFeed: boolean,
  instructions: string | undefined
): string => {
  const builtins = Object.keys(BUILTIN_CAPABILITIES).filter((id) =>
    enabled.some((server) => server.id === id)
  )
  const names = enabled
    .filter((server) => !(server.id in BUILTIN_CAPABILITIES))
    .map((server) => server.name.trim())
    .filter((name, index, all) => name.length > 0 && all.indexOf(name) === index)
    .toSorted((left, right) => left.localeCompare(right))
  const shown = names.slice(0, INTEGRATION_LIMIT)
  const more = names.length - shown.length
  return [
    ...builtins.map((id) => `- ${BUILTIN_CAPABILITIES[id]}`),
    ...(hasFeed ? [`- ${FEED_CAPABILITY}`] : []),
    ...(names.length === 0
      ? []
      : [`- Integrations: ${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`]),
    ...(instructions === undefined ? [] : [instructions])
  ].join("\n")
}
