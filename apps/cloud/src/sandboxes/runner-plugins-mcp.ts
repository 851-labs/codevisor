import {
  accountMeta,
  withAccountArguments,
  type PluginAccountSource
} from "@codevisor/mcp/plugin-accounts"
import { toolVisibleTo } from "@codevisor/mcp/plugin-apps"
import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type Tool
} from "@modelcontextprotocol/client"

import type { CloudEnv } from "../env.js"
import { SandboxFailure } from "./errors.js"
import {
  InvalidPluginAccount,
  pluginAccountSource,
  requireAccountEndpoint,
  toolCall
} from "./runner-plugins-accounts.js"
import { PluginSignInRequired } from "./runner-plugins-auth.js"
import type { RunnerPlugin } from "./runner-plugins-catalog.js"
import { pluginNetwork, pluginUrl } from "./runner-plugins-fetch.js"
import { pluginAuthorization, type PluginAccess } from "./runner-plugins-transport.js"
import type { SandboxServices } from "./services.js"

const discoveryTimeoutMs = 15_000
const callTimeoutMs = 100_000
const concurrentConnections = 6

interface Connection {
  readonly client: Client
  readonly accounts: PluginAccountSource | undefined
  readonly check: <T>(value: T) => T
}

interface PluginClient {
  readonly client: Client
  readonly meta: Record<string, unknown> | undefined
  readonly check: <T>(value: T) => T
}

interface Discovery {
  readonly tools: readonly Tool[]
  readonly description?: string | undefined
  readonly connectionState: "connected" | "unavailable" | "needsAuthorization" | "error"
  readonly detail?: string
}

type Account = Omit<PluginAccess, "request">

export const withPluginClient = async <T>(
  env: CloudEnv,
  services: SandboxServices,
  userId: string,
  plugin: RunnerPlugin,
  accountId: string | undefined,
  signal: AbortSignal,
  run: (connection: PluginClient) => Promise<T>
): Promise<T> => {
  if (accountId !== undefined && !plugin.accounts.some(({ id }) => id === accountId))
    throw new PluginSignInRequired()

  return connected(
    { env, services, userId },
    plugin,
    signal,
    async ({ client, accounts, check }) => {
      const meta = await accountMeta(accounts, plugin.id, accountId)
      if (accounts && !meta) throw new PluginSignInRequired()
      signal.throwIfAborted()
      return run({ client, meta, check })
    }
  )
}

export const pluginOperations = (
  env: CloudEnv,
  services: SandboxServices,
  userId: string,
  signal?: AbortSignal
) => {
  const account = { env, services, userId }
  const describe = async (plugin: RunnerPlugin, scope = deadline(signal, discoveryTimeoutMs)) => {
    const found = await discover(account, plugin, scope)
    return {
      id: plugin.id,
      name: plugin.name,
      catalogId: plugin.catalogId,
      transport: plugin.transport,
      authType: plugin.authType,
      auth: plugin.auth,
      accounts: plugin.accounts.map(({ label }) => label),
      ...found,
      description: found.description ?? plugin.description
    }
  }

  const catalog = async (plugins: readonly RunnerPlugin[]) => {
    const scope = deadline(signal, discoveryTimeoutMs)
    const results: Array<Awaited<ReturnType<typeof describe>>> = []
    const pending = plugins.entries()
    const worker = async () => {
      for (const [index, plugin] of pending) {
        signal?.throwIfAborted()
        results[index] = await describe(plugin, scope)
      }
    }
    const count = Math.min(plugins.length, concurrentConnections)
    await Promise.all(Array.from({ length: count }, worker))
    return results
  }

  const call = async (plugin: RunnerPlugin, name: string, args: Record<string, unknown>) => {
    signal?.throwIfAborted()
    if (plugin.transport === "stdio")
      return { localPlugin: plugin.name, catalogId: plugin.catalogId }
    const scope = deadline(signal, callTimeoutMs)
    try {
      return await connected(account, plugin, scope, async ({ client, accounts }) => {
        const tool = (await modelTools(client, scope)).find((candidate) => candidate.name === name)
        if (!tool) throw new MissingTool()
        const params = await toolCall(accounts, plugin, tool, args)
        scope.throwIfAborted()
        const { content, structuredContent, isError } = await client.callTool(params, {
          signal: scope,
          timeout: callTimeoutMs
        })
        return { content, structuredContent, isError }
      })
    } catch (cause) {
      if (cause instanceof MissingTool) throw new SandboxFailure(404, "No such model-visible tool")
      if (cause instanceof InvalidPluginAccount)
        throw new SandboxFailure(400, "Choose an account from plugins.describe")
      if (requiresSignIn(cause)) throw new SandboxFailure(409, signInMessage)
      if (scope.aborted) throw new SandboxFailure(504, "Plugin call interrupted")
      throw new SandboxFailure(502, "The plugin could not complete the tool call")
    }
  }

  return { catalog, describe, call }
}

class MissingTool extends Error {}

const signInMessage = "Reconnect this plugin in Codevisor and sync its sign-in"

const requiresSignIn = (cause: unknown) =>
  cause instanceof PluginSignInRequired || cause instanceof UnauthorizedError

const deadline = (signal: AbortSignal | undefined, timeoutMs: number) => {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

const discover = async (
  account: Account,
  plugin: RunnerPlugin,
  signal: AbortSignal
): Promise<Discovery> => {
  if (plugin.transport === "stdio")
    return {
      connectionState: "unavailable",
      tools: [],
      detail: "Requires a local plugin installation"
    }

  try {
    return await connected(account, plugin, signal, async ({ client, accounts }) => ({
      connectionState: "connected" as const,
      description: client.getServerVersion()?.description,
      tools: await withAccountArguments(accounts, plugin, await modelTools(client, signal))
    }))
  } catch (cause) {
    if (requiresSignIn(cause))
      return { connectionState: "needsAuthorization", tools: [], detail: signInMessage }
    return { connectionState: "error", tools: [], detail: "Could not load plugin tools" }
  }
}

const connected = async <T>(
  account: Account,
  plugin: RunnerPlugin,
  signal: AbortSignal,
  run: (connection: Connection) => Promise<T>
) => {
  signal.throwIfAborted()
  if (plugin.transport !== "http") throw new Error("This plugin requires a local installation")
  const url = pluginUrl(plugin.url ?? "")
  requireAccountEndpoint(plugin, url)

  const network = pluginNetwork(signal)
  const client = new Client(
    { name: "Codevisor", version: "0.1.0" },
    {
      versionNegotiation: { mode: "auto" },
      capabilities: { extensions: { "io.modelcontextprotocol/events": {} } }
    }
  )
  try {
    const access = { ...account, request: network.request }
    const { check, issue, options } = await pluginAuthorization(access, plugin, url)
    const accounts = pluginAccountSource(plugin, issue)
    const transport = new StreamableHTTPClientTransport(url, { ...options, fetch: network.request })
    await client.connect(transport, { signal })
    try {
      signal.throwIfAborted()
      return check(await run({ client, accounts, check }))
    } finally {
      if (transport.sessionId) await transport.terminateSession().catch(() => undefined)
    }
  } finally {
    await client.close().catch(() => undefined)
    await network.close()
  }
}

const modelTools = async (client: Client, signal: AbortSignal) => {
  const listed = await client.listTools(undefined, { signal })
  signal.throwIfAborted()
  return listed.tools.filter((tool) => toolVisibleTo(tool, "model")).map(publicTool)
}

const publicTool = ({
  name,
  title,
  description,
  inputSchema,
  outputSchema,
  annotations
}: Tool): Tool => ({
  name,
  ...(title !== undefined && { title }),
  ...(description !== undefined && { description }),
  inputSchema,
  ...(outputSchema && { outputSchema }),
  ...(annotations && { annotations })
})
