import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { AgentRuntimeError, type AgentRuntimeService } from "@codevisor/agent-runtime"
import type { SessionGoal } from "@codevisor/api"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { makeLocalFiles } from "@codevisor/files"
import { serveMachineRoutes } from "@codevisor/machine-routes"
import { makeTerminalManager } from "@codevisor/terminal"
import { makeLocalCheckouts } from "@codevisor/worktrees"
import { Effect } from "effect"
import { expect, it, onTestFinished, vi } from "vitest"

import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands } from "./chat-commands.js"
import type { UploadClientOptions } from "./chat-upload-client.js"
import { managedProject } from "./managed-project.js"
import { recordingRuntime } from "./recording-runtime.test-support.js"
import { sessionRequest, sessionRoutes } from "./session-routes.js"

const chatId = "892D0973-8375-4507-B9E8-6B88FE1B4B62"
const timestamp = "2026-01-01T00:00:00Z"
const session = { id: chatId, projectId: "project", harnessId: "codex" }
const availableModes = [
  { id: "agent", name: "Agent" },
  { id: "plan", name: "Plan" }
]
const goal: SessionGoal = {
  objective: "Review",
  status: "active",
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 0,
  createdAt: timestamp,
  updatedAt: timestamp
}

const cloudFor = async (
  harnessId: string,
  cwd: string,
  authMethod?: string
): Promise<UploadClientOptions> => {
  const key = new Uint8Array(32).fill(1)
  const cipher = await chatCipher(key)
  const start = { type: "start", commandId: "first", harnessId, cwd }
  const controls = { start, modeId: null, goal: null, hasHistory: false }
  const access = {
    kind: "agent",
    assignmentId: "first",
    harnessId,
    cwd,
    authMethod,
    accountId: "shared-1",
    accessToken: "usage-token"
  }
  return {
    api: () => "https://cloud.example",
    apiKey: "machine",
    keyFor: () => toBase64Url(key),
    fetch: async (url, init) => {
      const request = new Request(url, init)
      const path = new URL(request.url).pathname
      const root = "/api/machine/sessions/" + chatId
      const seal = async (reply: unknown) =>
        Response.json({
          sealed: await cipher.seal(chatAddress(chatId, "session", path), JSON.stringify(reply))
        })
      if (request.method === "POST" && path === "/api/machine/sandbox-credentials/credential/token")
        return Response.json({
          harnessId: "codex",
          accessToken: "token",
          organizationId: "organization"
        })
      if (request.method === "POST" && path === root + "/open")
        return seal({
          session,
          transcript: { items: [], goal },
          runtime: { sessionId: chatId, configOptions: [], supportsSteering: true }
        })
      if (request.method === "GET" && path === root + "/controls") return seal(controls)
      if (request.method === "POST" && path === root + "/agent-access") return seal(access)
      return Response.json({ error: "Unassigned" }, { status: 404 })
    }
  }
}

const serve = async (harnessId = "codex", authMethod?: string) => {
  const cwd = mkdtempSync(join(tmpdir(), "chat-control-routes-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const cloud = await cloudFor(harnessId, cwd, authMethod)
  const { runtime, calls } = recordingRuntime()
  const managed = managedProject(
    {
      sandboxId: "sandbox",
      id: session.projectId,
      name: "Project",
      createdAt: timestamp,
      folderPath: cwd,
      accountId: "managed-codex",
      credentialId: "credential"
    },
    runtime,
    cloud,
    cwd,
    { deviceId: "runner", name: "Sandbox" }
  )
  const account = vi.fn(managed.account)
  const setGoal = vi.fn<AgentRuntimeService["setGoal"]>(() => Effect.succeed(goal))
  const clearGoal = vi.fn<AgentRuntimeService["clearGoal"]>(() => Effect.void)
  const readHarnessUsageLimits = vi.fn<AgentRuntimeService["readHarnessUsageLimits"]>(() =>
    Effect.succeed({
      state: "available" as const,
      harnessId,
      fetchedAt: timestamp,
      windows: [{ id: "primary", label: "Session", usedPercent: 45 }]
    })
  )
  const commands = makeChatCommands({
    bindings: openChatBindings(cwd),
    runtime: {
      ...runtime,
      setGoal,
      clearGoal,
      readHarnessUsageLimits,
      loadedAgentMetadata: (sessionId) => ({
        sessionId,
        configOptions: [],
        supportsGoals: true,
        modes: { currentModeId: "agent", availableModes }
      })
    },
    account,
    sessionRequest: sessionRequest(cloud),
    recover: async () => undefined,
    sink: () => () => undefined,
    log: () => undefined
  })
  const routes = sessionRoutes(
    cloud,
    commands.configure,
    managed,
    commands.deliver,
    commands.retire,
    commands
  )
  const server = await serveMachineRoutes(
    {
      files: makeLocalFiles({ previewCache: cwd }),
      checkouts: makeLocalCheckouts({
        gitEnvironment: async () => ({}),
        findPullRequest: async () => undefined
      }),
      terminal: makeTerminalManager({}),
      sessionCwd: async () => undefined,
      ownedBranch: async () => undefined
    },
    routes
  )
  onTestFinished(server.close)
  const call = (path: string, method: string, body?: unknown) =>
    fetch(server.baseUrl + "/v1/sessions/" + chatId + "/" + path, {
      method,
      body: JSON.stringify(body)
    })
  return { call, calls, account, cwd, readHarnessUsageLimits, setGoal, clearGoal }
}

it("opens with the selected mode, harness capabilities and a pending goal clear before Cloud catches up", async () => {
  const { call } = await serve()
  expect((await call("mode", "POST", { modeId: "plan" })).status).toBe(202)
  expect((await call("goal", "POST", { objective: goal.objective })).status).toBe(202)
  const open = async () => {
    const response = await call("open", "POST", { session })
    expect(response.status).toBe(200)
    return response.json()
  }
  expect(await open()).toMatchObject({
    runtime: {
      sessionId: chatId,
      supportsSteering: true,
      supportsGoals: true,
      modes: { currentModeId: "plan", availableModes }
    },
    transcript: { goal }
  })
  expect((await call("goal", "DELETE")).status).toBe(204)
  expect(await open()).not.toHaveProperty("transcript.goal")
})

it("serves mode and goal actions with the native status codes, budget semantics and error responses", async () => {
  const { call, calls, setGoal, clearGoal } = await serve()
  expect((await call("goal", "POST", { status: "invalid" })).status).toBe(400)
  expect(calls).toEqual([])
  const mode = await call("mode", "POST", { modeId: "plan" })
  expect(mode.status).toBe(202)
  expect(await mode.json()).toEqual({ modeId: "plan" })
  expect(calls.at(-1)).toBe("mode agent-1 plan")

  const edit = await call("goal", "POST", {
    clientActionId: "edit",
    objective: goal.objective,
    tokenBudget: null
  })
  expect(edit.status).toBe(202)
  expect(await edit.json()).toEqual(goal)
  expect(setGoal).toHaveBeenCalledExactlyOnceWith("agent-1", {
    objective: goal.objective,
    tokenBudget: null
  })

  setGoal.mockReturnValueOnce(
    Effect.fail(new AgentRuntimeError({ operation: "setGoal", message: "Goal unavailable" }))
  )
  const failed = await call("goal", "POST", { status: "paused" })
  expect(failed.status).toBe(422)
  expect(await failed.json()).toEqual({ error: "Goal unavailable" })
  const cleared = await call("goal", "DELETE")
  expect(cleared.status).toBe(204)
  expect(clearGoal).toHaveBeenCalledExactlyOnceWith("agent-1")
})

it("returns unavailable usage for a Claude API key without sending it to the subscription endpoint", async () => {
  const { call, readHarnessUsageLimits, account } = await serve("claude-code", "apiKey")
  const response = await call("usage-limits", "GET")
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    state: "unavailable",
    accountId: "shared-1",
    harnessId: "claude-code"
  })
  expect(readHarnessUsageLimits).not.toHaveBeenCalled()
  expect(account).not.toHaveBeenCalled()
})

it.each(["codex", "claude-code"])(
  "checks the assigned %s account without opening a chat or rotating the tool gateway",
  async (harnessId) => {
    const { call, calls, cwd, account, readHarnessUsageLimits } = await serve(harnessId)
    const response = await call("usage-limits", "GET")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const accountId = harnessId === "codex" ? "managed-codex" : "shared-1"
    expect(await response.json()).toEqual({
      harnessId,
      accountId,
      state: "available",
      fetchedAt: timestamp,
      windows: [{ id: "primary", label: "Session", usedPercent: 45 }]
    })
    expect(calls).toEqual([])
    const context = { id: accountId, profileKind: "managed" }
    if (harnessId === "claude-code") {
      expect(account).not.toHaveBeenCalled()
      expect(readHarnessUsageLimits).toHaveBeenCalledExactlyOnceWith(harnessId, cwd, {
        ...context,
        env: { CLAUDE_CODE_OAUTH_TOKEN: "usage-token" }
      })
    } else {
      expect(readHarnessUsageLimits).toHaveBeenCalledExactlyOnceWith(
        harnessId,
        cwd,
        expect.objectContaining({
          ...context,
          env: { CODEX_HOME: join(cwd, "codex") },
          oauth: expect.objectContaining({ token: expect.any(Function) })
        })
      )
    }
  }
)
