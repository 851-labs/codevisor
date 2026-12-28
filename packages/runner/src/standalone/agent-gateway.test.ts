import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { harnessCatalog, type ToolGatewayConfig } from "@codevisor/agent-runtime"
import type { Harness } from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect } from "effect"
import { it, expect, onTestFinished, vi } from "vitest"

import { agentGateway } from "./agent-gateway.js"
import { claudeInstaller } from "./claude-install.js"

const setup = async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "runner-gateway-"))
  const root = join(dataDir, "project")
  const request = vi.fn<Parameters<typeof agentGateway>[0]["request"]>()
  const install = vi.fn(async () => {})
  const gateway = await agentGateway({ dataDir, root, request, install })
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

it("shares an in-flight installation, retries failures and skips a preinstalled CLI", async () => {
  const claude: Harness = {
    id: "claude-code",
    name: "Claude",
    enabled: true,
    symbolName: "claude",
    source: "builtIn",
    launchKind: "executable",
    readiness: { state: "ready", path: "/bin/claude" }
  }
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
