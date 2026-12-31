import { randomUUID } from "node:crypto"

import {
  isExternalClientKey,
  isFleetPath,
  remoteSessionKey,
  type CodevisorExecutionApp
} from "@codevisor/api"
import type {
  AutomationProviderContext,
  AutomationToolProvider,
  BrowserSetupBroker,
  ComputerUseApp,
  IOSChat
} from "@codevisor/automation"
import {
  browserResultPageUrl,
  feedToolDefinitions,
  iosToolDefinitions,
  CodeExecutionToolError,
  codevisorToolName
} from "@codevisor/automation"
import type { McpServerRecord } from "@codevisor/db"
import { CallToolResultSchema } from "@modelcontextprotocol/core"
import type { CallToolResult } from "@modelcontextprotocol/server"

import {
  DESCRIBE_SKILL_PATH,
  DESCRIBE_SKILLS_PATH,
  describeSkill,
  describeSkills
} from "./gateway-skill-calls.js"
import type { makeGatewayCatalog } from "./mcp-gateway-catalog.js"
import { makeGatewayUploads, uploadsFiles } from "./mcp-gateway-uploads.js"
import { isRecord } from "./mcp-guards.js"
import type {
  GatewayCallContext,
  GatewayOrigin,
  McpManagerConfig,
  RemoteGatewayCallOptions
} from "./mcp-manager-types.js"
import { pluginToolCall } from "./mcp-plugin-accounts.js"
import type { PluginAppViewStore } from "./mcp-plugin-app-views.js"
import { appViewRef, capturedAppView, toolVisibleTo } from "./mcp-plugin-apps.js"
import type { makeRecordingPublisher } from "./mcp-recording-artifacts.js"
import {
  type SandboxArtifactCollector,
  type SandboxArtifactPersistence,
  sandboxSuccessfulToolResult
} from "./mcp-sandbox-results.js"
import { run, type UpstreamConnection } from "./mcp-support.js"

export interface GatewayInvokeOptions {
  readonly artifacts?: SandboxArtifactCollector
  readonly signal?: AbortSignal
  readonly deadline?: number
  readonly callerAgentTicket?: string
  readonly onBrowser?: () => void
  readonly onBrowserPage?: (url: string) => void
  readonly onComputerApp?: (app: ComputerUseApp) => void
  readonly onIOSBuild?: IOSChat["showBuild"]
  readonly onAppView?: (app: CodevisorExecutionApp) => void
}

type GatewayCatalog = ReturnType<typeof makeGatewayCatalog>

export interface GatewayDispatchDeps {
  readonly appViews: PluginAppViewStore
  readonly artifactPersistence: SandboxArtifactPersistence
  readonly automationProviders: Map<string, AutomationToolProvider>
  readonly browserSetupBroker: BrowserSetupBroker
  readonly catalog: Pick<
    GatewayCatalog,
    "describeCatalogPath" | "gatewayServerAllowed" | "searchCatalog" | "sessionSkills"
  >
  readonly config: McpManagerConfig
  readonly connectUpstream: (id: string) => Promise<UpstreamConnection>
  readonly publishRecording: ReturnType<typeof makeRecordingPublisher>
  readonly record: (id: string) => Promise<McpServerRecord>
  readonly selfMachine: { readonly id: string; readonly name: string }
}

interface AutomationCallContext {
  readonly onIOSBuild?: IOSChat["showBuild"] | undefined
  readonly sessionId: string
  readonly projectId?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly deadline?: number | undefined
  readonly callerAgentTicket?: string | undefined
  readonly callerTitle?: string | undefined
}

interface BrowserCaller {
  readonly provider: AutomationToolProvider
  readonly context: AutomationCallContext
  readonly collector: SandboxArtifactCollector | undefined
  readonly remote: GatewayOrigin | undefined
  readonly onPage: ((url: string) => void) | undefined
}

const reportBrowserPage = (
  result: CallToolResult,
  onPage: ((url: string) => void) | undefined
): void => {
  const pageUrl = browserResultPageUrl(result)
  if (pageUrl !== undefined) onPage?.(pageUrl)
}

const providerToolName = (serverId: string, toolName: string): string =>
  serverId === "codevisor" ? codevisorToolName(toolName) : toolName

const definitionsFor = (
  provider: AutomationToolProvider,
  toolName: string
): AutomationToolProvider["tools"] => {
  if (provider.id !== "codevisor") return provider.tools
  if (toolName.startsWith("feed.")) return feedToolDefinitions
  if (toolName.startsWith("ios.")) return iosToolDefinitions
  return provider.tools
}

const assertAutomationToolArguments = (
  provider: AutomationToolProvider,
  toolName: string,
  args: Readonly<Record<string, unknown>>
): void => {
  if (provider.id !== "browser" && provider.id !== "computer" && provider.id !== "codevisor") {
    throw new Error(`Unknown automation provider: ${String(provider.id)}`)
  }
  const definition = definitionsFor(provider, toolName).find(
    (candidate) => candidate.name === toolName
  )
  if (definition === undefined) throw new Error(`Unknown ${provider.id} tool: ${toolName}`)
  const declared = definition.inputSchema.properties
  const properties = isRecord(declared) ? declared : {}
  const unknownArguments = Object.keys(args).filter((key) => !(key in properties))
  if (unknownArguments.length > 0) {
    throw new Error(
      `${provider.id}.${toolName} does not accept ${unknownArguments.map((key) => `\`${key}\``).join(", ")}`
    )
  }
}

export const makeGatewayDispatch = (deps: GatewayDispatchDeps) => {
  const {
    appViews,
    artifactPersistence,
    automationProviders,
    browserSetupBroker,
    catalog: { describeCatalogPath, gatewayServerAllowed, searchCatalog, sessionSkills },
    config,
    connectUpstream,
    publishRecording,
    record,
    selfMachine
  } = deps
  const uploads = makeGatewayUploads(config, selfMachine)

  const computerUsePermissionPrompt = (
    context: {
      readonly sessionId: string
      readonly signal?: AbortSignal | undefined
      readonly deadline?: number | undefined
    },
    remote: GatewayOrigin | undefined
  ): { readonly requestPermissions?: () => Promise<boolean> } => {
    if (remote !== undefined || isExternalClientKey(context.sessionId)) return {}

    return {
      requestPermissions: () =>
        browserSetupBroker.requestComputerUsePermissions(context.sessionId, {
          signal: context.signal,
          deadline: context.deadline
        })
    }
  }

  const browserProviderContext = (caller: BrowserCaller): AutomationProviderContext => ({
    ...caller.context,
    invokeBrowser: (name: string, nested: Record<string, unknown>) =>
      invokeNestedBrowserTool(caller, name, nested)
  })

  const invokeNestedBrowserTool = async (
    caller: BrowserCaller,
    name: string,
    nested: Record<string, unknown>
  ): Promise<unknown> => {
    const { provider, context, collector, remote, onPage } = caller
    const result = await invokeAutomationProvider(
      provider,
      context,
      name,
      nested,
      collector,
      remote,
      onPage
    )
    reportBrowserPage(result, onPage)
    return sandboxSuccessfulToolResult(result, nestedBrowserCollector(collector), "browser." + name)
  }

  const nestedBrowserCollector = (
    collector: SandboxArtifactCollector | undefined
  ): SandboxArtifactCollector =>
    collector ?? {
      content: [],
      maxItems: 20,
      maxBytes: 20_000_000,
      persistence: artifactPersistence
    }

  const invokeAutomationProvider = async (
    provider: AutomationToolProvider,
    context: AutomationCallContext,
    toolName: string,
    args: Readonly<Record<string, unknown>>,
    collector?: SandboxArtifactCollector,
    remote?: GatewayOrigin,
    onPage?: (url: string) => void,
    onApp?: (app: ComputerUseApp) => void
  ): Promise<CallToolResult> => {
    assertAutomationToolArguments(provider, toolName, args)
    if (provider.id === "codevisor" && toolName.startsWith("feed.")) {
      await assertFeedAvailable(context, remote)
    }
    const { callerTitle, ...callContext } = context
    let providerContext: AutomationProviderContext = callContext
    if (provider.id === "computer") {
      let agentLabel: string
      if (remote === undefined) {
        agentLabel =
          callerTitle ?? (await run(config.db.getSessionSummary(context.sessionId))).title
      } else {
        agentLabel = `${remote.sessionTitle ?? "Agent"} (from ${remote.machineName})`
      }
      providerContext = {
        ...callContext,
        agentLabel,
        publishRecording,
        ...computerUsePermissionPrompt(context, remote),
        ...(onApp === undefined ? {} : { onApp })
      }
    } else if (provider.id === "codevisor" && toolName.startsWith("ios.")) {
      if (!canUseIOSTool(context, toolName, remote) || !config.ios || !(await config.ios.enabled()))
        throw new Error("iOS Distribution is unavailable in this chat.")
      providerContext = {
        ...callContext,
        ios: {
          service: config.ios,
          showBuild: context.onIOSBuild
        }
      }
    } else if (provider.id === "codevisor" && remote !== undefined) {
      providerContext = {
        ...callContext,
        remoteCaller: {
          name: remote.sessionTitle,
          harnessId: remote.sessionHarnessId,
          botId: remote.botId,
          createdByAgentId: remote.createdByAgentId,
          createdByAgentMachineId: remote.createdByAgentMachineId
        }
      }
    } else if (provider.id === "browser") {
      providerContext = browserProviderContext({
        provider,
        context: callContext,
        collector,
        remote,
        onPage
      })
    }
    let safeArgs = args
    if (provider.id === "browser" && uploadsFiles(toolName, args)) {
      const paths = await uploads.uploadPaths(context.sessionId, remote, toolName, args)
      safeArgs = { ...args, paths }
    }
    if (provider.id === "browser" && toolName === "request_extension_install") {
      const outcome = await browserSetupBroker.requestExtensionInstall(context.sessionId, {
        signal: context.signal,
        deadline: context.deadline
      })
      return { content: [{ type: "text", text: JSON.stringify(outcome) }] }
    }
    return provider.invoke(providerContext, toolName, safeArgs)
  }

  const assertFeedAvailable = async (
    context: AutomationCallContext,
    remote: GatewayOrigin | undefined
  ): Promise<void> => {
    if (remote !== undefined || isExternalClientKey(context.sessionId)) {
      throw new Error("The feed is for Codevisor chats, on the machine they run on.")
    }
    if ((await config.feed?.enabled()) !== true) throw new Error("The feed is turned off.")
  }

  const newArtifactCollector = (): SandboxArtifactCollector => ({
    content: [],
    maxItems: 4,
    maxBytes: 10 * 1024 * 1024,
    persistence: artifactPersistence
  })

  const isRemoteOrigin = (origin: GatewayOrigin | undefined): origin is GatewayOrigin =>
    origin !== undefined && origin.machineId !== selfMachine.id

  const invokeGatewayTool = async (
    ctx: GatewayCallContext,
    path: string,
    args: unknown,
    options: GatewayInvokeOptions = {}
  ): Promise<unknown> => {
    const remote = isRemoteOrigin(ctx.origin) ? ctx.origin : undefined
    const scopeKey =
      remote === undefined ? ctx.sessionId : remoteSessionKey(remote.machineId, remote.sessionId)
    if (scopeKey === undefined) throw new Error("Gateway calls need a calling session")
    const sessionId = remote === undefined ? ctx.sessionId : undefined
    const projectId = remote === undefined ? ctx.projectId : undefined
    const artifacts = options.artifacts ?? newArtifactCollector()
    const input = isRecord(args) ? args : {}
    if (path === "search") {
      return searchCatalog(
        projectId,
        sessionId,
        typeof input.query === "string" ? input.query : "",
        typeof input.limit === "number" ? input.limit : 12
      )
    }
    if (path === "describe.tool") {
      if (typeof input.path !== "string") {
        throw new Error("machine.tools.describe.tool expects { path: string }")
      }
      return describeCatalogPath(projectId, sessionId, input.path)
    }
    if (path === DESCRIBE_SKILLS_PATH) {
      return describeSkills(await sessionSkills(projectId, sessionId))
    }
    if (path === DESCRIBE_SKILL_PATH) {
      return describeSkill(await sessionSkills(projectId, sessionId), input)
    }
    const separator = path.indexOf(".")
    if (separator <= 0 || separator === path.length - 1) {
      throw new Error(`Invalid tool path: ${path}`)
    }
    const serverId = path.slice(0, separator)
    const toolName = providerToolName(serverId, path.slice(separator + 1))
    const installed = await record(serverId)
    const allowed = await gatewayServerAllowed(serverId, projectId, sessionId)
    if (!installed.enabled || !allowed) {
      throw new Error(`${installed.name} is disabled for this session`)
    }
    const provider = automationProviders.get(serverId)
    if (provider !== undefined) {
      if (serverId === "browser") options.onBrowser?.()
      const result = await invokeAutomationProvider(
        provider,
        {
          sessionId: scopeKey,
          onIOSBuild: options.onIOSBuild,
          ...(projectId === undefined ? {} : { projectId }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
          ...(options.callerAgentTicket === undefined
            ? {}
            : { callerAgentTicket: options.callerAgentTicket }),
          ...localCallerTitle(ctx, remote)
        },
        toolName,
        input,
        artifacts,
        remote,
        options.onBrowserPage,
        options.onComputerApp
      )
      const pageUrl = serverId === "browser" ? browserResultPageUrl(result) : undefined
      if (pageUrl !== undefined) options.onBrowserPage?.(pageUrl)
      return sandboxSuccessfulToolResult(result, artifacts, path)
    }
    const connection = await connectUpstream(serverId)
    const tool = connection.tools.find((candidate) => candidate.name === toolName)
    if (tool !== undefined && !toolVisibleTo(tool, "model")) {
      throw new Error(`${path} is only available to the ${installed.name} app`)
    }
    const call = await pluginToolCall(config.accounts, installed, tool, input)
    const result = await connection.client.callTool(
      {
        name: toolName,
        arguments: call.arguments,
        ...(call.meta === undefined ? {} : { _meta: call.meta })
      },
      options.signal === undefined ? undefined : { signal: options.signal }
    )
    const parsed = CallToolResultSchema.parse(result)
    const view = capturedAppView({
      viewId: randomUUID(),
      machineId: selfMachine.id,
      sessionId: options.onAppView === undefined ? undefined : sessionId,
      server: installed,
      tool,
      accountId: call.accountId,
      toolInput: call.arguments,
      toolResult: parsed,
      createdAt: new Date().toISOString()
    })
    if (view !== undefined) {
      await appViews.save(view)
      options.onAppView?.(appViewRef(view))
    }
    return sandboxSuccessfulToolResult(parsed, artifacts, path)
  }

  const invokeRemoteGatewayCall = (
    origin: GatewayOrigin,
    path: string,
    args: unknown,
    options: RemoteGatewayCallOptions = {}
  ): Promise<unknown> => invokeGatewayTool({ origin }, path, args, options)

  const remoteBrowserUse = new Map<string, Map<string, GatewayOrigin>>()

  const finishRemoteBrowserTurn = async (sessionId: string): Promise<void> => {
    const machines = remoteBrowserUse.get(sessionId)
    if (machines === undefined || config.remoteInvoker === undefined) return
    remoteBrowserUse.delete(sessionId)
    const invoke = config.remoteInvoker
    await Promise.all(
      [...machines].map(([machine, origin]) =>
        invoke(machine, "browser.finalizeTabs", { native: true, turnEnded: true }, origin).catch(
          () => undefined
        )
      )
    )
  }

  const invokeOnMachine = (
    target: { readonly machine: string; readonly machineName?: string },
    path: string,
    args: unknown,
    origin: GatewayOrigin,
    signal: AbortSignal | undefined
  ): Promise<unknown> => {
    const name = target.machineName ?? target.machine
    if (isFleetPath(path)) throw new CodeExecutionToolError(`Unknown tool: ${path}`)
    if (config.remoteInvoker === undefined) {
      throw new CodeExecutionToolError(`${name} is unreachable: this server has no machine link`, {
        code: "machine_unavailable",
        details: { machineId: target.machine, name, phase: "before-send" }
      })
    }
    if (path.startsWith("browser.") && origin.sessionId !== undefined) {
      const machines = remoteBrowserUse.get(origin.sessionId) ?? new Map<string, GatewayOrigin>()
      machines.set(target.machine, origin)
      remoteBrowserUse.set(origin.sessionId, machines)
    }
    return config.remoteInvoker(target.machine, path, args, origin, signal)
  }

  return {
    finishRemoteBrowserTurn,
    invokeAutomationProvider,
    invokeGatewayTool,
    invokeOnMachine,
    invokeRemoteGatewayCall,
    newArtifactCollector
  }
}

const canUseIOSTool = (
  context: AutomationCallContext,
  toolName: string,
  remote: GatewayOrigin | undefined
): boolean => {
  if (remote !== undefined) return toolName === "ios.distribute"
  return !isExternalClientKey(context.sessionId) && context.onIOSBuild !== undefined
}

const localCallerTitle = (
  ctx: GatewayCallContext,
  remote: GatewayOrigin | undefined
): { readonly callerTitle?: string } => {
  const title = ctx.origin?.sessionTitle
  if (remote !== undefined || title === undefined) return {}
  return { callerTitle: title }
}
