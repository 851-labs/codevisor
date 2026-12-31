import { setTimeout as sleep } from "node:timers/promises"

import { isExternalClientKey } from "@codevisor/api"
import type { CallToolResult, Tool } from "@modelcontextprotocol/server"

import type { AutomationProviderContext, AutomationToolProvider } from "./automation-provider.js"
import { textToolResult } from "./automation-provider.js"
import { codevisorAgentTools } from "./codevisor-agent-tools.js"
import {
  makeCodevisorApi,
  type CodevisorApi,
  type CodevisorApiConnection
} from "./codevisor-api-client.js"
import { bearerHeaders, requestBody, requestInit, requestUrl } from "./codevisor-api-request.js"
import { resourceResult, responseError, textResult } from "./codevisor-api-response.js"
import { CODEVISOR_API_TOOLS, type CodevisorApiToolSpec } from "./codevisor-api-tools.js"
import { codevisorEventTools } from "./codevisor-event-tools.js"
import { codevisorFeedTools, feedToolDefinitions } from "./codevisor-feed-tools.js"
import { codevisorIOSTools } from "./codevisor-ios-tools.js"
import { codevisorPluginTools } from "./codevisor-plugin-tools.js"
import { codevisorToolName } from "./codevisor-tool-aliases.js"
import { toolInputSchema } from "./codevisor-tool-schema.js"
import { shapedToolResult } from "./codevisor-tool-shapes.js"
import { recordOrEmpty, type UnknownRecord } from "./unknown-values.js"

export { CODEVISOR_TOOL_ALIASES, codevisorToolName } from "./codevisor-tool-aliases.js"
export { feedToolDefinitions } from "./codevisor-feed-tools.js"
export { CODEVISOR_BOT_TOOL_NAMES } from "./codevisor-api-tools.js"

const commonAgentTools = [...codevisorAgentTools, ...codevisorEventTools, ...codevisorPluginTools]
const agentTools = [...commonAgentTools, ...codevisorFeedTools, ...codevisorIOSTools]

export const iosToolDefinitions = codevisorIOSTools.map((tool) => tool.definition)

const tools: ReadonlyArray<Tool> = [
  {
    name: "context.current",
    description:
      "Return where you are: agentId, projectId, workspaceId, worktreeName (your git worktree, absent for the project folder), createdByAgentId and createdByAgentMachineId (the agent that started you and the machine it runs on, if an agent started you), the machine you run on, and clientId (the app window that sent the current message, absent for automations and agent-sent messages). An MCP client outside Codevisor gets externalClient (its name) and no agentId, because it has no Codevisor chat.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  ...commonAgentTools.map((tool) => tool.definition),
  ...CODEVISOR_API_TOOLS.map((spec): Tool => ({
    name: spec.name,
    description: spec.description,
    inputSchema: toolInputSchema(spec)
  }))
]

export const codevisorToolNames = (): ReadonlyArray<string> =>
  [...tools, ...feedToolDefinitions, ...iosToolDefinitions].map((tool) => tool.name)

const invokeApiTool = async (
  getBaseUrl: () => string,
  getBearerToken: () => Promise<string>,
  spec: CodevisorApiToolSpec,
  context: AutomationProviderContext,
  args: UnknownRecord
): Promise<CallToolResult> => {
  if (unconfirmed(spec, args)) throw confirmationRequired(spec)
  const url = requestUrl(getBaseUrl, spec, context, args)

  const headers = bearerHeaders(await getBearerToken(), context)
  const request = requestBody(spec, context, args, url)
  const init = requestInit(spec, context, headers, request)
  const response = await sendRequest(spec, url, init)
  if (!response.ok) throw await responseError(spec, response)

  if (spec.response === "image") {
    const data = Buffer.from(await response.arrayBuffer()).toString("base64")
    const mimeType = response.headers.get("content-type") ?? "image/png"
    return { content: [{ type: "image", data, mimeType }] }
  }
  if (spec.response === "binary") {
    const bytes = Buffer.from(await response.arrayBuffer())
    return resourceResult(url, response, bytes)
  }
  return textResult(response, shapedText(spec, await response.text()), request.clampedToMs)
}

const sendRequest = async (spec: CodevisorApiToolSpec, url: URL, init: RequestInit) => {
  if (spec.name !== "projects.clone") return fetch(url, init)

  url.searchParams.set("background", "1")
  let response = await fetch(url, init)
  while (response.status === 202) {
    const id = recordOrEmpty(await response.json()).cloneId
    if (typeof id !== "string" || !id || id === "." || id === "..")
      throw new Error("The server didn't return a clone ID")
    const status = new URL(url.pathname + "/" + encodeURIComponent(id), url)
    response = await fetch(status, {
      method: "GET",
      headers: init.headers ?? {},
      signal: init.signal ?? null
    })
    if (response.status === 202) await sleep(1000, undefined, { signal: init.signal ?? undefined })
  }
  return response
}

const shapedText = (spec: CodevisorApiToolSpec, text: string): string => {
  if (text.length === 0) return text
  try {
    return JSON.stringify(shapedToolResult(spec, JSON.parse(text)))
  } catch {
    return text
  }
}

const invokeAgentTool = async (
  connection: CodevisorApiConnection,
  context: AutomationProviderContext,
  toolName: string,
  args: UnknownRecord,
  options: CodevisorProviderOptions
): Promise<CallToolResult | undefined> => {
  const tool = agentTools.find((candidate) => candidate.definition.name === toolName)
  if (tool === undefined) return undefined
  const api =
    options.agentApi?.(context, toolName) ?? makeCodevisorApi(connection, context, toolName)
  return textToolResult(JSON.stringify(await tool.run({ api, context }, args)))
}

const unconfirmed = (spec: CodevisorApiToolSpec, args: UnknownRecord): boolean =>
  spec.confirm === true && args.confirm !== true

const confirmationRequired = (spec: CodevisorApiToolSpec): Error =>
  new Error(
    `${spec.name} requires confirm: true — show the user what this call will run ` +
      "(via the matching discover tool) and get their explicit approval first"
  )

export interface CodevisorCurrentContext {
  readonly workspaceId?: string
  readonly worktreeName?: string
  readonly createdByAgentId?: string
  readonly createdByAgentMachineId?: string
  readonly machine?: { readonly id: string; readonly name: string }
  readonly clientId?: string
  readonly externalClient?: { readonly name: string }
}

export interface CodevisorProviderOptions {
  readonly agentApi?: (
    context: AutomationProviderContext,
    toolName: string
  ) => CodevisorApi | undefined
  readonly currentContext?: (context: AutomationProviderContext) => Promise<CodevisorCurrentContext>
}

export const makeCodevisorProvider = (
  getBaseUrl: () => string,
  getBearerToken: () => Promise<string>,
  options: CodevisorProviderOptions = {}
): AutomationToolProvider => ({
  id: "codevisor",
  tools,
  invoke: async (context, requestedName, args) => {
    const toolName = codevisorToolName(requestedName)
    if (toolName === "context.current") {
      const extra = (await options.currentContext?.(context)) ?? {}
      return textToolResult(
        JSON.stringify({
          ...(isExternalClientKey(context.sessionId) ? {} : { agentId: context.sessionId }),
          ...(extra.externalClient === undefined ? {} : { externalClient: extra.externalClient }),
          ...(context.projectId === undefined ? {} : { projectId: context.projectId }),
          ...(extra.workspaceId === undefined ? {} : { workspaceId: extra.workspaceId }),
          ...(extra.worktreeName === undefined ? {} : { worktreeName: extra.worktreeName }),
          ...createdByFields(extra),
          ...(extra.machine === undefined
            ? {}
            : { machine: { machineId: extra.machine.id, name: extra.machine.name } }),
          ...(extra.clientId === undefined ? {} : { clientId: extra.clientId })
        })
      )
    }
    const agentResult = await invokeAgentTool(
      { getBaseUrl, getBearerToken },
      context,
      toolName,
      args,
      options
    )
    if (agentResult !== undefined) return agentResult
    const spec = CODEVISOR_API_TOOLS.find((candidate) => candidate.name === toolName)
    if (spec === undefined) throw new Error(`Unknown Codevisor tool: ${toolName}`)
    return invokeApiTool(getBaseUrl, getBearerToken, spec, context, args)
  },
  closeSession: async () => undefined,
  close: async () => undefined
})

const createdByFields = (extra: CodevisorCurrentContext) => {
  if (extra.createdByAgentId === undefined) return {}
  return {
    createdByAgentId: extra.createdByAgentId,
    ...(extra.createdByAgentMachineId === undefined
      ? {}
      : { createdByAgentMachineId: extra.createdByAgentMachineId })
  }
}
