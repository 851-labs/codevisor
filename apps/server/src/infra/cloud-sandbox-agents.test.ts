import type { Sandbox } from "@codevisor/api"
import { describe, expect, it } from "vitest"

import { makeCloudSandboxAgents } from "./cloud-sandbox-agents.js"

const waiting = (overrides: Partial<Sandbox> = {}): Sandbox => ({
  id: "sbx-1",
  provider: "daytona",
  name: "Fix flake",
  projectId: "p-1",
  state: "ready",
  createdAt: "2026-12-11T00:00:00.000Z",
  machineId: "machine-sandbox",
  remoteProjectId: "remote-project",
  agent: {
    prompt: "Fix the flaky test",
    title: "Fix flake",
    harness: "codex",
    createdByAgentId: "parent-agent",
    createdByAgentMachineId: "machine-mac"
  },
  ...overrides
})

const harness = (sandboxes: ReadonlyArray<Sandbox>, waits: ReadonlyArray<Sandbox> = []) => {
  const requests: Array<{ method: string; path: string; body: unknown }> = []
  const toolCalls: Array<{ machineId: string; tool: string; args: unknown; sessionId?: string }> =
    []
  const queued = [...waits]
  const announced: Array<number> = []
  const agents = makeCloudSandboxAgents({
    serverId: "machine-mac",
    log: () => undefined,
    changed: () => announced.push(requests.length),
    cloud: {
      request: async (method, path, body) => {
        requests.push({ method, path, body })
        if (path === "/api/sandboxes") return sandboxes
        if (path.endsWith("/wait")) return { ...queued.shift(), timedOut: false }
        return undefined
      }
    },
    remoteTools: {
      call: async (machineId, tool, args, sessionId) => {
        toolCalls.push({ machineId, tool, args, ...(sessionId === undefined ? {} : { sessionId }) })
        return { agentId: "child-agent", workspaceId: "WS-1" }
      }
    }
  })
  return { agents, announced, requests, toolCalls }
}

describe("starting a cloud sandbox's agent from the machine of the agent that asked for it", () => {
  it("starts it as that agent, so the child stays linked to its parent, and tells the cloud", async () => {
    const { agents, requests, toolCalls } = harness([
      waiting(),
      waiting({
        id: "sbx-2",
        agent: { ...waiting().agent!, createdByAgentMachineId: "machine-other" }
      }),
      waiting({ id: "sbx-3", agentId: "already" }),
      waiting({ id: "sbx-4", state: "cloning" })
    ])

    await agents.startWaiting()

    expect(toolCalls).toEqual([
      {
        machineId: "machine-sandbox",
        tool: "codevisor.agents.start",
        args: {
          prompt: "Fix the flaky test",
          title: "Fix flake",
          checkout: "project",
          harness: "codex",
          project: "remote-project",
          clientActionId: "sandbox:remote-project"
        },
        sessionId: "parent-agent"
      }
    ])
    expect(requests.at(-1)).toEqual({
      method: "POST",
      path: "/api/sandboxes/sbx-1/agent",
      body: { agentId: "child-agent", workspaceId: "ws-1" }
    })
  })

  it("follows a new sandbox until it is ready, then starts the agent once", async () => {
    const { agents, toolCalls } = harness(
      [],
      [waiting({ state: "syncing" }), waiting({ state: "cloning" }), waiting()]
    )

    agents.startWhenReady("sbx-1")
    await expect.poll(() => toolCalls.length).toBe(1)
  })

  it("announces the sandbox as soon as it is asked for, and again once its agent is recorded", async () => {
    const { agents, announced, requests } = harness([], [waiting()])

    agents.startWhenReady("sbx-1")
    expect(announced).toEqual([0])

    await expect.poll(() => announced.at(-1)).toBe(2)
    expect(requests.at(-1)?.path).toBe("/api/sandboxes/sbx-1/agent")
  })

  it("stops following a sandbox that failed", async () => {
    const { agents, requests, toolCalls } = harness([], [waiting({ state: "failed" })])

    agents.startWhenReady("sbx-1")
    await expect.poll(() => requests.length).toBe(1)

    expect(toolCalls).toEqual([])
  })
})
