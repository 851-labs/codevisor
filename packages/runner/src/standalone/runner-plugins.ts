import { shapedCodevisorAnswer } from "@codevisor/automation/code-execution"
import { searchGatewayCatalog } from "@codevisor/mcp/gateway-core"
import {
  sandboxSuccessfulToolResult,
  type SandboxArtifactCollector,
  type SandboxArtifactPersistence
} from "@codevisor/mcp/sandbox-results"
import {
  isCallToolResult,
  isSpecType,
  type CallToolResult,
  type Tool
} from "@modelcontextprotocol/server"
import { z } from "zod"

import type { sessionRequest } from "./session-routes.js"

const plugin = z.object({
  id: z.uuid(),
  name: z.string(),
  catalogId: z.string().optional(),
  transport: z.enum(["http", "stdio"]),
  authType: z.enum(["none", "bearer", "oauth"]),
  auth: z.enum(["none", "mcpOAuth", "fields", "oauth2"]),
  accounts: z.array(z.string()),
  description: z.string().optional(),
  connectionState: z.enum(["connected", "needsAuthorization", "unavailable", "error"]),
  detail: z.string().optional(),
  tools: z.array(z.custom<Tool>(isSpecType.Tool))
})

type Plugin = z.infer<typeof plugin>

export type PairedPluginCall = (
  path: string,
  args: unknown,
  signal?: AbortSignal
) => Promise<unknown>

const remoteTool = z.object({
  serverId: z.uuid(),
  serverName: z.string(),
  name: z.string(),
  description: z.string().optional(),
  title: z.string().optional(),
  inputSchema: z.object({ type: z.literal("object") }).passthrough()
})
const remotePlugin = z.object({
  name: z.string(),
  ready: z.literal(true),
  enabled: z.literal(true),
  toolDetails: z.array(remoteTool)
})

export interface RunnerPlugins {
  readonly invoke: (path: string, args: unknown, signal?: AbortSignal) => Promise<unknown>
  readonly tools: (
    signal?: AbortSignal
  ) => Promise<Array<{ server: { id: string; name: string }; tool: Tool }>>
  readonly content: () => CallToolResult["content"]
}

export const runnerPluginTools = [
  "plugins.list",
  "plugins.search",
  "plugins.describe",
  "plugins.tools"
] as const

const catalogPaths = new Set(runnerPluginTools.map((tool) => "codevisor." + tool))

export const isRunnerPluginPath = (path: string) =>
  catalogPaths.has(path) || path === "search" || path === "describe.tool" || !!toolPath(path)

export const runnerPlugins = (
  request: ReturnType<typeof sessionRequest>,
  chatId: string,
  persistence?: SandboxArtifactPersistence,
  paired?: PairedPluginCall
): RunnerPlugins => {
  const artifacts: SandboxArtifactCollector = {
    content: [],
    maxItems: 4,
    maxBytes: 10 * 1024 * 1024,
    ...(persistence && { persistence })
  }
  const send = async (body: unknown, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    const response = await request(chatId, "plugins", "", body, signal)
    signal?.throwIfAborted()
    return response
  }

  const onPeer = async (name: string, signal?: AbortSignal) => {
    if (!paired) throw new Error("Connect a machine with " + name + " installed")
    const response = await paired("codevisor.plugins.describe", { plugin: name }, signal)
    const remote = remotePlugin.parse(response)
    if (remote.name !== name) throw new Error("Plugin identity mismatch")
    return remote.toolDetails.filter((tool) => tool.serverName === name)
  }
  const resolve = async (server: Plugin, signal?: AbortSignal): Promise<Plugin> => {
    if (!paired || server.connectionState !== "unavailable") return server
    try {
      const remote = await onPeer(server.name, signal)
      const tools = remote
        .map(({ serverId: _id, serverName: _server, ...tool }) => tool)
        .filter(isSpecType.Tool)
      if (!tools.length) return server
      return { ...server, tools, connectionState: "connected", detail: "Runs on a paired machine" }
    } catch {
      signal?.throwIfAborted()
      return server
    }
  }
  const catalog = async (signal?: AbortSignal) => {
    const servers = z.array(plugin).parse(await send({ action: "catalog" }, signal))
    return Promise.all(servers.map((server) => resolve(server, signal)))
  }
  const describe = async (name: string, signal?: AbortSignal) =>
    resolve(plugin.parse(await send({ action: "describe", plugin: name }, signal)), signal)

  const tools = async (signal?: AbortSignal) =>
    (await catalog(signal)).flatMap(({ id, name, tools: listed }) =>
      listed.map((tool) => ({ server: { id, name }, tool }))
    )

  const invoke = async (path: string, args: unknown, signal?: AbortSignal) => {
    const input = z.record(z.string(), z.unknown()).parse(args ?? {})
    switch (path) {
      case "codevisor.plugins.list":
        return shapedCodevisorAnswer("plugins.list", (await catalog(signal)).map(serverSummary))
      case "codevisor.plugins.search": {
        const query = z.string().default("").parse(input.query)
        return { items: (await catalog(signal)).filter(matches(query)).map(directoryItem) }
      }
      case "codevisor.plugins.describe":
        return pluginDescription(await describe(z.string().min(1).parse(input.plugin), signal))
      case "codevisor.plugins.tools": {
        const server = await describe(z.uuid().parse(input.mcpId), signal)
        return shapedCodevisorAnswer("plugins.tools", toolDetails(server))
      }
      case "search": {
        const query = z.string().default("").parse(input.query)
        const limit = z.number().default(12).parse(input.limit)
        return searchGatewayCatalog(query, limit, new Set(["codevisor"]), await tools(signal), [])
      }
      case "describe.tool": {
        const target = requireTool(z.string().parse(input.path))
        const server = await describe(target.plugin, signal)
        const tool = server.tools.find(({ name }) => name === target.tool)
        if (!tool) throw new Error(server.detail ?? "No such plugin tool")
        return tool
      }
      default: {
        const target = requireTool(path)
        const result = await send({ action: "call", ...target, arguments: input }, signal)
        if (isPaired(result)) {
          const remote = await onPeer(result.pairedPlugin, signal)
          const match = remote.find((tool) => tool.name === target.tool)
          if (!paired || !match) throw new Error("No such paired plugin tool")
          return paired(match.serverId + "." + match.name, input, signal)
        }
        if (!isCallToolResult(result)) throw new Error("Invalid plugin result")
        return sandboxSuccessfulToolResult(result, artifacts, path)
      }
    }
  }

  return { invoke, tools, content: () => artifacts.content }
}

const isPaired = (result: unknown): result is { pairedPlugin: string } =>
  z.strictObject({ pairedPlugin: z.string() }).safeParse(result).success

const toolPath = (path: string) => {
  const separator = path.indexOf(".")
  if (separator <= 0 || separator === path.length - 1) return undefined
  const id = z.uuid().safeParse(path.slice(0, separator))
  if (id.success) return { plugin: id.data, tool: path.slice(separator + 1) }
  return undefined
}

const requireTool = (path: string) => {
  const target = toolPath(path)
  if (!target) throw new Error("Use a plugin tool path from machines.current.tools.search")
  return target
}

const serverSummary = (server: Plugin) => ({
  id: server.id,
  name: server.name,
  catalogId: server.catalogId,
  kind: "managed",
  enabled: true,
  transport: server.transport,
  authType: server.authType,
  connectionState: server.connectionState,
  detail: server.detail,
  toolCount: server.tools.length,
  capabilities: {
    tools: server.tools.map(({ name, description }) => ({ name, description })),
    events: [],
    skills: [],
    panes: [],
    ingress: []
  }
})

const directoryItem = (server: Plugin) => ({
  plugin: server.id,
  name: server.name,
  description: server.description,
  installed: true,
  enabled: true,
  ready: server.connectionState === "connected",
  detail: server.detail,
  auth: server.auth,
  accounts: server.accounts,
  tools: server.tools.map((tool) => tool.name),
  events: [],
  skills: [],
  panes: []
})

const toolDetails = (server: Plugin) =>
  server.tools.map((tool) => ({
    ...tool,
    serverId: server.id,
    serverName: server.name,
    path: server.id + "." + tool.name
  }))

const pluginDescription = (server: Plugin) => ({
  ...directoryItem(server),
  toolDetails: toolDetails(server),
  eventDetails: []
})

const matches = (query: string) => {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  return (server: Plugin) => {
    if (!terms.length) return true
    const text = [
      server.name,
      server.catalogId,
      server.description,
      ...server.tools.flatMap(({ name, title, description }) => [name, title, description])
    ]
      .join(" ")
      .toLowerCase()
    return terms.some((term) => text.includes(term))
  }
}
