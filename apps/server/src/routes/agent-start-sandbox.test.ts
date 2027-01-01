import { existsSync, mkdtempSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { decode, StartedSandboxAgent } from "@codevisor/api"
import { scratchWorkspacesRoot } from "@codevisor/db"
import { afterEach, describe, expect, it, vi } from "vitest"

import { readyHarness, sandboxHarness } from "../infra/sandbox-test-support.js"
import { jsonRequest, run, startWithApp, tempDirs } from "../test-support.js"
import { idOf } from "./response-test-support.js"
import type { SandboxesService } from "./sandboxes.js"

afterEach(() => {
  delete process.env["CODEVISOR_WORKTREES_ROOT"]
})

const scratchFolders = (): ReadonlyArray<string> =>
  existsSync(scratchWorkspacesRoot()) ? readdirSync(scratchWorkspacesRoot()) : []

const sandboxServer = async (
  callerSelections?: Record<string, string>,
  cloud?: SandboxesService["cloud"]
) => {
  process.env["CODEVISOR_WORKTREES_ROOT"] = mkdtempSync(join(tmpdir(), "codevisor-sandbox-trees-"))
  tempDirs.push(process.env["CODEVISOR_WORKTREES_ROOT"])
  const harness = await sandboxHarness({ onCurl: readyHarness("codex") })
  const server = await startWithApp(
    {
      ...harness.services,
      sandboxes: {
        sandboxes: harness.machines,
        catalog: harness.catalog,
        ...(cloud === undefined ? {} : { cloud })
      }
    },
    undefined,
    { id: "server-owner" }
  )
  const post = (path: string, body: unknown) =>
    jsonRequest(server, path, { method: "POST", body: JSON.stringify(body) })
  const caller = await callerIn(post, callerSelections)
  const startAgent = (fields: Record<string, unknown>) =>
    post("/v1/agents", {
      prompt: "Fix the flaky test",
      title: "Fix flake",
      callerAgentId: caller,
      project: harness.storedProjectId,
      ...fields
    })
  return { harness, server, caller, startAgent }
}

const callerIn = async (
  post: (path: string, body: unknown) => Promise<{ readonly body: unknown }>,
  configSelections?: Record<string, string>
): Promise<string> => {
  const folderPath = mkdtempSync(join(tmpdir(), "codevisor-sandbox-caller-"))
  tempDirs.push(folderPath)
  const project = idOf((await post("/v1/projects", { folderPath, name: "Caller" })).body)
  const session = { projectId: project, harnessId: "codex", configSelections }
  return idOf((await post("/v1/sessions", session)).body)
}

describe("POST /v1/agents with a sandbox profile", () => {
  it("times a failed sandbox step without logging the request or error", async () => {
    const { harness, startAgent } = await sandboxServer()
    let now = 0
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now)
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const create = vi.spyOn(harness.machines, "create").mockImplementation(async () => {
      now += 2500
      throw new Error("private failure")
    })
    try {
      await startAgent({ sandbox: "profile-1" })
      const lines = log.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.includes("agents.start:"))
      expect(lines).toEqual([
        expect.stringMatching(/^\S+ \[.*\] agents.start: local sandbox took 2500 ms$/)
      ])
    } finally {
      clock.mockRestore()
      log.mockRestore()
      create.mockRestore()
    }
  })

  it("returns one sandbox for concurrent starts and a retry after the answer was lost", async () => {
    const { harness, startAgent } = await sandboxServer()
    const start = () => startAgent({ sandbox: "profile-1", clientActionId: "first" })
    const responses = await Promise.all([start(), start(), start(), start()])
    await harness.machines.settled()
    const retry = await start()
    expect(retry.status).toBe(202)
    expect(responses.map((response) => response.body)).toEqual(Array(4).fill(retry.body))
    expect(await harness.machines.list()).toHaveLength(1)
    expect(harness.toolCalls.filter((call) => call.tool === "codevisor.agents.start")).toHaveLength(
      1
    )
  })

  it("answers at once with the new sandbox, then starts the agent on it for the caller", async () => {
    const { harness, caller, startAgent } = await sandboxServer()

    const response = await startAgent({ sandbox: "ubuntu sandbox", labels: { k: "v" } })
    await harness.machines.settled()

    expect(response.status).toBe(202)
    expect(decode(StartedSandboxAgent)(response.body)).toEqual({
      sandboxId: "id-1",
      title: "Fix flake",
      projectId: harness.storedProjectId,
      profileId: "profile-1",
      state: "creating"
    })
    expect(await harness.machines.get("id-1")).toMatchObject({
      name: "Fix flake",
      state: "ready",
      agentId: "remote-agent",
      agent: { harness: "codex", labels: { k: "v" }, createdByAgentId: caller }
    })
    expect(harness.toolCalls.at(-1)).toMatchObject({
      tool: "codevisor.agents.start",
      sessionId: caller
    })
  })

  it("passes the caller's model along for the same harness, and a chosen model as is", async () => {
    const { harness, startAgent } = await sandboxServer({ model: "gpt-6" })

    await startAgent({ sandbox: "profile-1" })
    await startAgent({ sandbox: "profile-1", harness: "claude-code" })
    await startAgent({ sandbox: "profile-1", model: "gpt-6-mini" })
    await harness.machines.settled()

    const agents = (await harness.machines.list()).map((machine) => machine.agent)
    expect(agents.map((agent) => [agent?.harness, agent?.model])).toEqual([
      ["codex", "gpt-6"],
      ["claude-code", undefined],
      ["codex", "gpt-6-mini"]
    ])
  })

  it("starts an agent with no caller as a plain chat on the sandbox", async () => {
    const { harness, startAgent } = await sandboxServer()

    const response = await startAgent({
      sandbox: "profile-1",
      callerAgentId: undefined,
      harness: "codex"
    })
    await harness.machines.settled()

    expect(response.status).toBe(202)
    expect((await harness.machines.get("id-1")).agent?.createdByAgentId).toBeUndefined()
  })

  it("starts nobody when a limit from another machine would get lost on the way to the sandbox", async () => {
    const { harness, startAgent } = await sandboxServer()

    const response = await startAgent({
      sandbox: "profile-1",
      callerAgentId: undefined,
      harness: "codex",
      callerDefaults: { harness: "codex", configSelections: { mode: "read-only" } }
    })

    expect(response).toMatchObject({
      status: 422,
      body: { error: expect.stringContaining("can't be passed on") }
    })
    expect(await harness.machines.list()).toEqual([])
  })

  it("starts a no-project chat in an empty folder on the sandbox", async () => {
    const { harness, startAgent } = await sandboxServer()

    const response = await startAgent({
      sandbox: "profile-1",
      project: undefined,
      checkout: "none"
    })
    await harness.machines.settled()

    const started = decode(StartedSandboxAgent)(response.body)
    const home = (await run(harness.services.db.listProjects)).find(
      (project) => project.id === started.projectId
    )
    expect(response.status).toBe(202)
    expect(home).toMatchObject({ isScratch: true })
    expect(harness.toolCalls.map((call) => call.tool)).toEqual([
      "codevisor.projects.create_scratch",
      "codevisor.agents.start"
    ])
    expect(harness.toolCalls.at(-1)?.args).toMatchObject({
      checkout: "project",
      project: "remote-scratch"
    })
    expect(await harness.machines.get("id-1")).toMatchObject({
      state: "ready",
      agentId: "remote-agent"
    })
  })

  it("leaves no folder behind when a no-project sandbox chat can't start", async () => {
    const { startAgent } = await sandboxServer()

    const response = await startAgent({ sandbox: "gpu box", project: undefined, checkout: "none" })

    expect(response.status).toBe(422)
    expect(scratchFolders()).toEqual([])
  })

  it("names the profiles there are when none matches", async () => {
    const { harness, startAgent } = await sandboxServer()

    const unknown = await startAgent({ sandbox: "gpu box" })
    await harness.settings.removeProfile("profile-1")
    const none = await startAgent({ sandbox: "gpu box" })

    expect(unknown).toMatchObject({
      status: 422,
      body: {
        error: 'No sandbox profile matches "gpu box". Profiles: Ubuntu Sandbox (profile-1)'
      }
    })
    expect(none).toMatchObject({
      status: 422,
      body: { error: "There are no sandbox profiles yet; create one first" }
    })
  })

  it("hands a profile kept in Codevisor Cloud to the cloud, then starts the agent itself so it stays linked to its caller", async () => {
    const sent: Array<{ method: string; path: string; body: unknown }> = []
    const followed: Array<string> = []
    const cloud: SandboxesService["cloud"] = {
      exchange: async (method, path, body) => {
        sent.push({ method, path, body })
        return {
          status: 202,
          body: {
            sandboxId: "cloud-1",
            title: "Fix flake",
            projectId: "p",
            profileId: "d",
            state: "creating"
          }
        }
      },
      awaitingHandoff: async () => [],
      restore: async () => undefined,
      startAgentWhenReady: (sandboxId) => followed.push(sandboxId)
    }
    const { harness, caller, startAgent } = await sandboxServer({ model: "gpt-6" }, cloud)

    const response = await startAgent({ sandbox: "Daytona small" })

    expect(response).toMatchObject({ status: 202, body: { sandboxId: "cloud-1" } })
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/api/agents",
        body: expect.objectContaining({
          prompt: "Fix the flaky test",
          sandbox: "Daytona small",
          harness: "codex",
          model: "gpt-6",
          callerAgentId: caller,
          callerAgentMachineId: "server-owner",
          project: harness.storedProjectId
        })
      }
    ])
    expect(followed).toEqual(["cloud-1"])
    expect(await harness.machines.list()).toEqual([])
  })

  it("answers 501 when the server has no sandbox support", async () => {
    const { harness } = await sandboxServer()
    const bare = await startWithApp(harness.services, undefined, { id: "server-owner" })
    const caller = await callerIn((path, body) =>
      jsonRequest(bare, path, { method: "POST", body: JSON.stringify(body) })
    )

    const response = await jsonRequest(bare, "/v1/agents", {
      method: "POST",
      body: JSON.stringify({
        prompt: "Fix it",
        title: "Fix",
        callerAgentId: caller,
        project: harness.storedProjectId,
        sandbox: "profile-1"
      })
    })

    expect(response.status).toBe(501)
  })
})
