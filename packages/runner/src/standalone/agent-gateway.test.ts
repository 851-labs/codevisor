import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  harnessCatalog,
  type ToolGatewayConfig,
  type HarnessAccountContext
} from "@codevisor/agent-runtime"
import type { Harness, SessionSummary } from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect } from "effect"
import { it, expect, onTestFinished, vi } from "vitest"

import { idleRuntime } from "../test-support.js"
import { agentGateway } from "./agent-gateway.js"
import { claudeInstaller } from "./claude-install.js"
import { managedProject } from "./managed-project.js"

const setup = async (options: Partial<Parameters<typeof agentGateway>[0]> = {}) => {
  const dataDir = await mkdtemp(join(tmpdir(), "runner-gateway-"))
  const root = join(dataDir, "project")
  const request = vi.fn<Parameters<typeof agentGateway>[0]["request"]>()
  const install = vi.fn(async () => {})
  const gateway = await agentGateway({ dataDir, root, request, install, ...options })
  onTestFinished(async () => {
    await gateway.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  return { request, install, gateway, root }
}

const send = (
  tools: ToolGatewayConfig,
  name?: string,
  args?: unknown,
  headers?: Record<string, string>
) =>
  fetch(tools.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer " + tools.bearerToken,
      ...headers
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      ...(name
        ? { method: "tools/call", params: { name, arguments: args } }
        : { method: "tools/list" })
    })
  })

it("scopes the loopback tools to the parent and does not install Claude for Codex-only chats", async () => {
  const { gateway, request, install } = await setup()
  const tools = gateway.tools("first")
  const other = gateway.tools("second")
  expect((await send({ ...tools, bearerToken: "another" })).status).toBe(401)
  expect((await send(tools, undefined, undefined, { origin: "https://example.com" })).status).toBe(
    403
  )
  expect((await send(tools, undefined, undefined, { "x-forwarded-for": "127.0.0.1" })).status).toBe(
    403
  )
  const list = await (await send(tools)).text()
  expect(list).toContain("agents_start")
  expect(list).toContain("agents_wait")
  expect(list).toContain("agents_archive")
  expect(list).not.toContain("token")
  const agentId = crypto.randomUUID()
  request.mockResolvedValueOnce({ agentId })
  const args = { prompt: "review", title: "Review" }
  expect(await (await send(tools, "agents_start", args)).text()).toContain(agentId)
  expect(request).toHaveBeenCalledWith("first", "agents", "", {
    ...args,
    action: "start",
    checkout: "shared"
  })
  request.mockResolvedValueOnce({ state: "idle", lastReply: "done" })
  expect(await (await send(other, "agents_wait", { agentId })).text()).toContain("done")
  expect(request).toHaveBeenLastCalledWith("second", "agents", "", { action: "status", agentId })
  await send(tools, "agents_message", { agentId, prompt: "continue" })
  expect(request).toHaveBeenLastCalledWith("first", "agents", "", {
    action: "message",
    agentId,
    prompt: "continue"
  })
  await send(tools, "agents_list", {})
  expect(request).toHaveBeenLastCalledWith("first", "agents", "", { action: "list" })
  request.mockResolvedValueOnce({ agentId, archived: true })
  expect(await (await send(tools, "agents_archive", { agentId })).text()).toContain("archived")
  expect(request).toHaveBeenLastCalledWith(agentId.toUpperCase(), "archive", "", {
    callerAgentId: "first"
  })
  request.mockRejectedValueOnce(new HttpFailure(404, "No such agent"))
  expect(await (await send(tools, "agents_status", { agentId })).text()).toContain("No such agent")
  request.mockClear()
  await send(other, "agents_archive", { agentId, callerAgentId: "first" })
  await send(other, "agents_start", { ...args, parentId: "first" })
  expect(request).not.toHaveBeenCalled()
  gateway.forget("first")
  expect((await send(tools)).status).toBe(401)
  expect((await send(other)).ok).toBe(true)
  expect(install).not.toHaveBeenCalled()
})

it("gets the pinned Claude sign-in before installing and keeps credentials out of child environments", async () => {
  const { gateway, request, install, root } = await setup()
  const id = crypto.randomUUID()
  const token = { cwd: root, accountId: "shared-test", accessToken: "cloud-oauth" }
  request.mockResolvedValue(token)
  await expect(gateway.account(id, "/other")).rejects.toThrow("checkout")
  expect(install).not.toHaveBeenCalled()
  const context = await gateway.account(id, root)
  expect(install).toHaveBeenCalledOnce()
  expect(request).toHaveBeenCalledWith(id, "claude-token", "", { rejected: undefined })
  expect(context.id).toBe(token.accountId)
  expect(context.env?.CLAUDE_CODE_OAUTH_TOKEN).toBeTruthy()
  expect(JSON.stringify(context)).not.toContain(token.accessToken)
  const endpoint = context.env?.ANTHROPIC_BASE_URL + "/v1/models"
  expect((await fetch(endpoint)).status).toBe(401)
  gateway.forget(id)
  expect(
    (
      await fetch(endpoint, {
        headers: { authorization: "Bearer " + context.env?.CLAUDE_CODE_OAUTH_TOKEN }
      })
    ).status
  ).toBe(401)
  request.mockResolvedValue({ ...token, authMethod: "apiKey" })
  const apiKey = await gateway.account(id, root)
  expect(apiKey.env?.ANTHROPIC_API_KEY).toBeTruthy()
  expect(JSON.stringify(apiKey)).not.toContain(token.accessToken)
})

it("discovers the selected Claude child's controls without revoking its active tools", async () => {
  const project = { id: crypto.randomUUID(), name: "Project" }
  const { gateway, root, request } = await setup({ project })
  const child: SessionSummary = {
    id: crypto.randomUUID(),
    projectId: project.id,
    serverId: "runner",
    title: "Agent",
    origin: "codevisor",
    createdAt: new Date().toISOString(),
    createdByAgentId: crypto.randomUUID(),
    harnessId: "claude-code",
    harnessAccountId: "shared-claude",
    cwd: root
  }
  const sibling = { ...child, id: crypto.randomUUID(), harnessAccountId: "shared-other" }
  const assignment = {
    kind: "agent",
    harnessId: child.harnessId,
    assignmentId: "first",
    accountId: child.harnessAccountId,
    cwd: root,
    accessToken: "private"
  }
  let chats: SessionSummary[] = [sibling, child]
  request.mockImplementation(async (id, action) => {
    if (action === "navigation" && id === project.id) return chats
    if (action === "agent-access" && id === child.id) return assignment
    throw new Error("Unexpected account request")
  })
  const active = gateway.tools(child.id)
  const inspected: HarnessAccountContext[] = []
  const runtime = idleRuntime()
  const managed = managedProject(
    {
      ...project,
      createdAt: child.createdAt,
      folderPath: root,
      sandboxId: "sandbox",
      accountId: "codex",
      credentialId: "credential"
    },
    {
      ...runtime,
      discoverHarnesses: Effect.succeed([claude]),
      inspectHarness: (_id, cwd, context, selections) => {
        expect(cwd).toBe(root)
        expect(selections).toEqual({ model: "sonnet" })
        inspected.push(context!)
        return Effect.succeed({ sessionId: "probe", configOptions: [], supportsGoals: true })
      }
    },
    { api: () => "https://cloud.example", apiKey: "machine", keyFor: () => "" },
    root,
    { deviceId: "runner", name: "Sandbox" }
  )
  const url = new URL("http://runner/v1/capabilities?harnessId=claude-code&config.model=sonnet")
  url.searchParams.set("cwd", root)
  const discover = () => managed.discover(url, gateway.inspectClaude)
  expect(await discover()).toEqual({ harnesses: [] })
  url.searchParams.set("sessionId", child.id.toUpperCase())
  expect(await discover()).toMatchObject({
    harnesses: [{ harness: { id: "claude-code" }, supportsGoals: true }]
  })
  expect(inspected[0]?.id).toBe(child.harnessAccountId)
  expect(JSON.stringify(inspected)).not.toContain(assignment.accessToken)
  const env = inspected[0]!.env!
  const probe = await fetch(env.ANTHROPIC_BASE_URL + "/v1/models", {
    headers: { authorization: "Bearer " + env.CLAUDE_CODE_OAUTH_TOKEN }
  })
  expect(probe.status).toBe(401)
  expect((await send(active)).status).toBe(200)
  url.searchParams.set("cwd", "/another")
  expect(await discover()).toEqual({ harnesses: [] })
  url.searchParams.set("cwd", root)
  chats = [{ ...child, isArchived: true }]
  expect(await discover()).toEqual({ harnesses: [] })
  chats = [child]
  url.searchParams.delete("sessionId")
  expect(await discover()).toMatchObject({ harnesses: [{ harness: { id: "claude-code" } }] })
})

const claude: Harness = {
  id: "claude-code",
  name: "Claude",
  enabled: true,
  symbolName: "claude",
  source: "builtIn",
  launchKind: "executable",
  readiness: { state: "ready", path: "/bin/claude" }
}
it("shares an in-flight installation, retries failures and skips a preinstalled CLI", async () => {
  const installed: Harness[] = []
  const runtime = {
    catalog: harnessCatalog,
    discoverHarnesses: Effect.sync(() => installed),
    refreshEnvironment: Effect.sync(() => {
      installed.push(claude)
    })
  }
  const run = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("failed"))
    .mockResolvedValue(undefined)
  const install = claudeInstaller(runtime, run)
  await expect(install()).rejects.toThrow("install Claude Code")
  await Promise.all([install(), install()])
  await claudeInstaller(runtime, run)()
  expect(run).toHaveBeenCalledTimes(2)
  expect(run).toHaveBeenCalledWith("curl -fsSL https://claude.ai/install.sh | bash")
})

it("lets a sandbox chat discover, describe and use an integration with the paired machine's account", async () => {
  const machine = { id: "sandbox", name: "Sandbox" }
  const requests: unknown[] = []
  const plugin = crypto.randomUUID()
  const path = plugin + ".search_models"
  const invoke = async (_id: string, body: string) => {
    const call = JSON.parse(body)
    requests.push(call)
    const replies: Record<string, unknown> = {
      search: { items: [{ kind: "tool", path, server: plugin, name: "search_models" }], total: 1 },
      "describe.tool": { name: "search_models", inputSchema: { type: "object" } },
      [path]: { models: ["demo"] },
      "describe.skills": { skills: [{ name: "art", summary: "Art tools", builtin: false }] },
      "describe.skill": { text: "Read the model schema", isError: false }
    }
    return { status: 200, body: JSON.stringify({ result: replies[call.path] }) }
  }
  const { gateway } = await setup({
    machine,
    cloud: {
      machines: () => [
        {
          deviceId: "mac",
          serverId: "studio",
          publicKey: "test",
          online: true,
          name: "Studio",
          lastSeenAt: "now"
        }
      ],
      request: invoke
    }
  })
  const chatId = crypto.randomUUID()
  const tools = gateway.tools(chatId)
  const execute = async (code: string) =>
    (await send(tools, "execute", { description: "Find models", code })).text()
  const catalog = await (await send(tools)).text()
  expect(catalog).toContain('"execute"')
  expect(catalog).toContain('"skills"')
  const result = await execute(`async () => {
    const m = machines.current
    const { items } = await m.tools.search({query:"fal"})
    const info = await m.tools.describe.tool({path:items[0].path})
    return [m.name, info.name, await m.tools[items[0].path]({query:"demo"})]
  }`)
  expect(result).toContain("demo")
  expect(result).toContain("Sandbox")
  expect(await (await send(tools, "skills", { name: "art" })).text()).toContain(
    "Read the model schema"
  )
  expect(requests).toContainEqual(
    expect.objectContaining({
      path,
      args: { query: "demo" },
      origin: { machineId: machine.id, machineName: machine.name, sessionId: chatId }
    })
  )
})
