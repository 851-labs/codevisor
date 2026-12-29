import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  harnessCatalog,
  type ToolGatewayConfig,
  type HarnessAccountContext
} from "@codevisor/agent-runtime"
import { Harness, ServerCapabilities, type SessionSummary } from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect, Schema } from "effect"
import { it, expect, onTestFinished, vi } from "vitest"

import { idleRuntime } from "../test-support.js"
import { agentGateway } from "./agent-gateway.js"
import { claudeInstaller } from "./claude-install.js"
import { managedProject } from "./managed-project.js"

const setup = async (options: Partial<Parameters<typeof agentGateway>[0]> = {}) => {
  const dataDir = await mkdtemp(join(tmpdir(), "runner-gateway-"))
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const root = join(dataDir, "project")
  const request = vi.fn<Parameters<typeof agentGateway>[0]["request"]>()
  const install = vi.fn(async () => {})
  const gateway = await agentGateway({ dataDir, root, request, install, ...options })
  onTestFinished(gateway.close)
  return { request, install, gateway, root, dataDir }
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

const projectGateway = async (harnessId: "codex" | "claude-code") => {
  const project = {
    id: "project",
    name: "Project",
    createdAt: "2026-01-01T00:00:00Z",
    sandboxId: "sandbox",
    accountId: "shared-primary",
    credentialId: "credential",
    harnessId
  }
  const { gateway, root, request, install, dataDir } = await setup({ project })
  const cloud = vi.fn<typeof fetch>()
  const inspect = vi.fn<ReturnType<typeof idleRuntime>["inspectHarness"]>(() =>
    Effect.succeed({
      sessionId: "probe",
      configOptions: [],
      steersAtNextStep: harnessId === "claude-code"
    })
  )
  const installed: Harness[] = [{ ...claude, id: "codex", name: "Codex", enabled: false }]
  install.mockImplementationOnce(async () => {
    installed.push({ ...claude, enabled: false })
  })
  const managed = managedProject(
    { ...project, folderPath: root },
    {
      ...idleRuntime(),
      discoverHarnesses: Effect.succeed(installed),
      inspectHarness: inspect
    },
    { api: () => "https://cloud.example", apiKey: "machine", keyFor: () => "", fetch: cloud },
    dataDir,
    { deviceId: "runner", name: "Sandbox" }
  )
  const discover = (path: string) =>
    managed.discover(new URL("http://runner/v1/" + path), gateway.inspectClaude)
  return { project, managed, discover, cloud, gateway, root, request, install, inspect }
}

it.each(["codex", "claude-code"] as const)(
  "reports the pinned %s API key as authenticated before the first chat exists",
  async (harnessId) => {
    const { project, discover, cloud, root, request, inspect } = await projectGateway(harnessId)
    const accessToken = "private-api-key"
    cloud.mockImplementation(async () =>
      Response.json({ harnessId, authMethod: "apiKey", accessToken })
    )
    const listed = await discover("harnesses")
    const capabilities = await discover(
      "capabilities?harnessId=" + harnessId + "&config.model=chosen"
    )
    const selected = {
      id: harnessId,
      enabled: true,
      auth: {
        state: "authenticated",
        activeAccountId: project.accountId,
        accounts: [
          {
            id: project.accountId,
            authState: "authenticated",
            authMethod: "apiKey",
            isActive: true
          }
        ]
      }
    }
    expect(Schema.decodeUnknownSync(Schema.Array(Harness))(listed)).toMatchObject([selected])
    expect(Schema.decodeUnknownSync(ServerCapabilities)(capabilities)).toMatchObject({
      harnesses: [{ harness: selected, steersAtNextStep: harnessId === "claude-code" }]
    })
    expect(JSON.stringify([listed, capabilities])).not.toContain(accessToken)
    expect(request).not.toHaveBeenCalled()
    expect(inspect).toHaveBeenCalledExactlyOnceWith(
      harnessId,
      root,
      expect.objectContaining({ id: project.accountId }),
      { model: "chosen" }
    )
    const env = inspect.mock.calls[0]![2]!.env!
    if (harnessId === "codex") expect(env.OPENAI_API_KEY).toBe(accessToken)
    else {
      expect(env.ANTHROPIC_API_KEY).toBeTruthy()
      expect(JSON.stringify(env)).not.toContain(accessToken)
      const expired = await fetch(env.ANTHROPIC_BASE_URL + "/unsupported", {
        headers: { "x-api-key": env.ANTHROPIC_API_KEY! }
      })
      expect(expired.status).toBe(401)
    }
  }
)

it("rejects a mismatched sign-in and never starts Claude for another project's folder", async () => {
  const { project, managed, discover, cloud, install, inspect, root } =
    await projectGateway("claude-code")
  const session = { projectId: project.id, harnessId: project.harnessId }
  managed.validateOpen({ session, project: { folderPath: root } })
  expect(() => managed.validateOpen({ session, project: { folderPath: "/elsewhere" } })).toThrow(
    "project"
  )
  expect(await discover("harnesses?harnessId=codex")).toEqual([])
  expect(cloud).not.toHaveBeenCalled()
  cloud.mockResolvedValueOnce(Response.json({ harnessId: "codex", accessToken: "private" }))
  await expect(discover("capabilities")).rejects.toMatchObject({ status: 502 })
  expect(install).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
})

it("uses the project credential before opening Claude and the assigned chat for later requests", async () => {
  const local = fetch
  const forwarded: Array<string | null> = []
  const upstream: typeof fetch = async (_url, init) => {
    forwarded.push(new Headers(init?.headers).get("authorization"))
    if (forwarded.length === 1) return new Response(null, { status: 401 })
    return new Response(null, { status: 200 })
  }
  vi.stubGlobal("fetch", upstream)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const { discover, request, cloud, gateway, managed, root, project, inspect } =
    await projectGateway("claude-code")
  const { accountId, harnessId } = project
  const models = async (context: HarnessAccountContext) => {
    const env = context.env!
    const url = new URL(env.ANTHROPIC_BASE_URL + "/v1/models")
    expect(url.hostname).toBe("127.0.0.1")
    return local(url, { headers: { authorization: "Bearer " + env.CLAUDE_CODE_OAUTH_TOKEN } })
  }
  cloud.mockImplementation(async (url, init) => {
    expect(url).toBe("https://cloud.example/api/machine/sandbox-credentials/credential/token")
    const { rejected } = await new Request(url, init).json()
    return Response.json({ harnessId, accessToken: rejected === "expired" ? "renewed" : "expired" })
  })
  inspect.mockImplementation((_id, _cwd, context) =>
    Effect.promise(async () => {
      expect((await models(context!)).ok).toBe(true)
      return { sessionId: "probe", configOptions: [] }
    })
  )
  await discover("capabilities")
  expect(forwarded).toEqual(["Bearer expired", "Bearer renewed"])

  const id = crypto.randomUUID().toUpperCase()
  const binding = { cwd: root, harnessId, assignmentId: "first" }
  const chat: SessionSummary = {
    id,
    harnessId,
    cwd: root,
    serverId: "runner",
    projectId: project.id,
    title: "Main",
    origin: "codevisor",
    createdAt: project.createdAt,
    harnessAccountId: accountId
  }
  request.mockImplementation(async (target, action) => {
    if (target === project.id && action === "navigation") return [chat]
    if (target === id && action === "agent-access")
      return { ...binding, kind: "agent", accountId, accessToken: "initial" }
    if (target === id && action === "claude-token")
      return { accountId, cwd: root, accessToken: "assigned" }
    throw new Error("Unexpected request")
  })
  const active = await gateway.assignedAccount(binding, id, () => managed.account(binding))
  expect(JSON.stringify(active)).not.toContain("initial")
  const selected = "capabilities?sessionId=" + id.toLowerCase()
  request.mockResolvedValueOnce([{ ...chat, harnessAccountId: "shared-other" }])
  expect(await discover(selected)).toEqual({ harnesses: [] })
  await discover(selected)
  expect((await models(active)).ok).toBe(true)
  expect(forwarded.slice(2)).toEqual(["Bearer assigned", "Bearer assigned"])
  gateway.forget(id)
  expect((await models(active)).status).toBe(401)
})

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
