import { CHAT_KEY_HEADER } from "@codevisor/api"
import { makeCodeExecutor } from "@codevisor/automation/code-execution"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { expect, it, vi } from "vitest"

import { isRunnerPluginPath, runnerPlugins } from "./runner-plugins.js"
import { sessionRequest } from "./session-routes.js"

const chatId = "163780A3-6ABC-46AC-8714-1F439FC1A696"
const id = "573c9c96-0284-819e-b9a1-6a63dd101b51"
const model = {
  name: "models.search",
  description: "Look up media models",
  inputSchema: { type: "object", properties: { query: { type: "string" } } }
}
const fal = {
  id,
  name: "Fal",
  transport: "http",
  authType: "oauth",
  auth: "mcpOAuth",
  connectionState: "connected",
  accounts: [],
  tools: [model]
}
const path = id + "." + model.name

it("discovers, describes and invokes a dotted MCP tool through execute and the sealed chat session", async () => {
  const key = new Uint8Array(32).fill(5)
  const cipher = await chatCipher(key)
  const route = "/api/machine/sessions/" + chatId + "/plugins"
  const requests: unknown[] = []
  const image = { type: "image", mimeType: "image/png", data: "YQ==" }
  const replies = [
    [fal],
    fal,
    [fal],
    fal,
    { content: [image], structuredContent: { matches: ["video"] } }
  ]
  const request = sessionRequest({
    api: () => "https://cloud.example",
    keyFor: () => toBase64Url(key),
    apiKey: "runner",
    fetch: async (input, init) => {
      const sent = new Request(input, init)
      expect(sent.url).toBe("https://cloud.example" + route)
      expect(sent.headers.get("x-api-key")).toBe("runner")
      expect(sent.headers.get(CHAT_KEY_HEADER)).toBe(toBase64Url(key))
      requests.push(await sent.json())
      const sealed = await cipher.seal(
        chatAddress(chatId, "session", route),
        JSON.stringify(replies.shift())
      )
      return Response.json({ sealed })
    }
  })
  const plugins = runnerPlugins(request, chatId)
  const result = await makeCodeExecutor().execute(
    `async () => {
      const [item] = (await plugins.search({ query: "media" })).items
      const description = await plugins.describe({ plugin: item.plugin })
      const tools = machines.current.tools
      const [match] = (await tools.search({ query: "Fal", limit: 1 })).items
      const tool = await tools.describe.tool({ path: match.path })
      const answer = await tools[match.path]({ query: "video" })
      return { item, path: description.toolDetails[0].path, match, tool, answer }
    }`,
    { invoke: (call) => plugins.invoke(call.path, call.args) },
    { context: { machine: { id: "sandbox", name: "Linux" } } }
  )
  expect(result.error).toBeUndefined()
  expect(result.result).toMatchObject({
    item: { plugin: id, ready: true, auth: "mcpOAuth", tools: ["models.search"] },
    path,
    match: { path, kind: "tool", server: id },
    tool: model,
    answer: { matches: ["video"], artifacts: [{ emitted: true, mediaType: "image/png" }] }
  })
  expect(plugins.content()).toEqual([image])
  expect(requests).toEqual([
    { action: "catalog" },
    { action: "describe", plugin: id },
    { action: "catalog" },
    { action: "describe", plugin: id },
    { action: "call", plugin: id, tool: "models.search", arguments: { query: "video" } }
  ])
})

it("retains Codevisor's mcpId and items contract and reports disconnected plugins without tools", async () => {
  const offline = {
    ...fal,
    connectionState: "needsAuthorization",
    detail: "Reconnect Fal",
    tools: []
  }
  const request = vi
    .fn()
    .mockResolvedValueOnce([fal])
    .mockResolvedValueOnce(fal)
    .mockResolvedValueOnce([offline])
    .mockResolvedValueOnce(offline)
  const plugins = runnerPlugins(request, chatId)
  expect(await plugins.invoke("codevisor.plugins.list", {})).toMatchObject({
    items: [{ mcpId: id, enabled: true, toolCount: 1 }]
  })
  expect(await plugins.invoke("codevisor.plugins.tools", { mcpId: id })).toMatchObject({
    items: [{ serverId: id, serverName: "Fal", name: model.name, inputSchema: model.inputSchema }]
  })
  expect(await plugins.invoke("codevisor.plugins.search", { query: "fal" })).toMatchObject({
    items: [{ ready: false, tools: [], detail: "Reconnect Fal" }]
  })
  await expect(plugins.invoke("describe.tool", { path })).rejects.toThrow("Reconnect Fal")
})

it("keeps setup and machine operations outside the plugin dispatcher and never retries failed calls", async () => {
  const request = vi.fn().mockResolvedValue({
    content: [{ type: "text", text: "Unknown model" }],
    isError: true
  })
  const plugins = runnerPlugins(request, chatId)
  expect(isRunnerPluginPath("codevisor.plugins.request_setup")).toBe(false)
  expect(isRunnerPluginPath("codevisor.plugins.remove")).toBe(false)
  expect(isRunnerPluginPath("codevisor.shell.exec")).toBe(false)
  expect(isRunnerPluginPath(path)).toBe(true)
  await expect(plugins.invoke("codevisor.plugins.remove", {})).rejects.toThrow("plugin tool path")
  await expect(plugins.invoke(path, {}, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError"
  })
  expect(request).not.toHaveBeenCalled()
  await expect(plugins.invoke(path, {})).rejects.toThrow("Unknown model")
  expect(request).toHaveBeenCalledOnce()
})

it("maps a synced stdio plugin to the paired installation and checks Cloud before each call", async () => {
  const remoteId = crypto.randomUUID()
  const local = {
    ...fal,
    transport: "stdio",
    connectionState: "unavailable",
    tools: [],
    name: "Local"
  }
  let enabled = true
  const request = vi.fn(async (_chat: string, _action: string, _query: string, body?: unknown) => {
    if (!enabled) throw new Error("Disabled")
    if (JSON.stringify(body) === JSON.stringify({ action: "catalog" })) return [local]
    return { pairedPlugin: local.name }
  })
  const peer = vi.fn(async (tool: string, _args: unknown, _signal?: AbortSignal) => {
    if (tool === "codevisor.plugins.describe")
      return {
        name: local.name,
        enabled: true,
        ready: true,
        toolDetails: [{ ...model, serverId: remoteId, serverName: local.name }]
      }
    return { found: "ok" }
  })
  const installed = runnerPlugins(request, chatId, undefined, peer)
  expect(await installed.tools()).toMatchObject([{ server: { id, name: local.name }, tool: model }])
  const args = { query: "demo" }
  expect(await installed.invoke(path, args)).toEqual({ found: "ok" })
  expect(peer).toHaveBeenLastCalledWith(remoteId + "." + model.name, args, undefined)
  enabled = false
  await expect(installed.invoke(path, args)).rejects.toThrow("Disabled")
  expect(peer).toHaveBeenCalledTimes(3)
})
