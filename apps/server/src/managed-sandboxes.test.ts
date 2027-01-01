import { SANDBOX_CONSENT_NEEDED, type Project, type Sandbox } from "@codevisor/api"
import { describe, expect, it, vi } from "vitest"

import { CloudSandboxError, type CloudSandboxClient } from "./infra/cloud-sandbox-client.js"
import { FAKE_PROFILE, presence } from "./infra/sandbox-test-support.js"
import { managedSandboxes } from "./managed-sandboxes.js"
import { HttpFailure } from "./server-context.js"
import { jsonRequest, makeServices, run, startWithApp } from "./test-support.js"

const machine = { id: "managed", name: "Managed sandbox" }
const sandbox: Sandbox = {
  id: "box",
  name: "Build",
  provider: FAKE_PROFILE.provider,
  profileId: FAKE_PROFILE.id,
  projectId: "repo",
  createdAt: "2026-12-01T00:00:00.000Z",
  state: "ready",
  machineId: "new-server"
}

const managedServer = async (...args: Parameters<typeof managedSandboxes>) => {
  const { services } = await makeServices(machine.id)
  return startWithApp({ ...services, sandboxes: managedSandboxes(...args) }, undefined, machine)
}

const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) })

describe("sandbox operations from a managed server", () => {
  it("reports a rejected managed credential instead of showing an empty sandbox list", async () => {
    const request = vi
      .fn<CloudSandboxClient["request"]>()
      .mockRejectedValue(new HttpFailure(401, "invalid machine credential"))
    const server = await managedServer(request)

    const response = await jsonRequest(server, "/v1/sandboxes")

    expect(response).toEqual({ status: 401, body: { error: "invalid machine credential" } })
  })

  it("uses a Cloud profile to provision and follow a sandbox without a machine link", async () => {
    const creating = { ...sandbox, state: "creating" }
    const lines = [{ machineId: "box", stage: "clone", stream: "stdout", line: "Cloned" }]
    const request = vi.fn<CloudSandboxClient["request"]>(async (method, path) => {
      switch (`${method} ${path}`) {
        case "GET /api/sandbox-profiles":
          return { profiles: [FAKE_PROFILE] }
        case "POST /api/sandboxes":
          return creating
        case "GET /api/sandboxes":
          return [sandbox]
        case "GET /api/sandboxes/box/log?last=1":
          return { lines }
        case "POST /api/sandboxes/box/wait":
          return { ...sandbox, timedOut: false }
        default:
          throw new Error(`Unexpected Cloud request: ${method} ${path}`)
      }
    })
    const server = await managedServer(request)
    const create = { profileId: FAKE_PROFILE.id, projectId: "repo", harnessId: "codex" }

    expect((await jsonRequest(server, "/v1/sandbox-profiles")).body).toEqual({
      profiles: [FAKE_PROFILE]
    })
    expect(await jsonRequest(server, "/v1/sandboxes", post(create))).toEqual({
      status: 201,
      body: creating
    })
    const wait = { timeoutMs: 40_000 }
    expect((await jsonRequest(server, "/v1/sandboxes/box/wait", post(wait))).body).toEqual({
      ...sandbox,
      timedOut: false
    })
    expect((await jsonRequest(server, "/v1/sandboxes")).body).toEqual([sandbox])
    expect((await jsonRequest(server, "/v1/sandboxes/box/log?last=1")).body).toEqual({ lines })
    expect(request).toHaveBeenCalledWith("POST", "/api/sandboxes", create)
    expect(request).toHaveBeenCalledWith("POST", "/api/sandboxes/box/wait", wait)
  })

  it("supplies the assigned checkout only for a new sandbox using that project", async () => {
    const project: Project = {
      id: "runner-project",
      name: "App",
      repoUrl: "https://github.com/example/app.git",
      origin: "codevisor",
      createdAt: sandbox.createdAt,
      locations: []
    }
    const request = vi.fn<CloudSandboxClient["request"]>().mockResolvedValue(sandbox)
    const fleet = { machines: vi.fn(() => []), request: vi.fn() }
    const server = await managedServer(request, { machine, fleet, project })
    const create = { projectId: "RUNNER-PROJECT", profileId: FAKE_PROFILE.id }
    const other = { ...create, projectId: "different" }
    const restore = { ...create, restoreFrom: "archive" }
    const explicit = { ...create, repoUrl: "https://github.com/example/other.git" }

    for (const body of [create, other, restore, explicit]) {
      const response = await jsonRequest(server, "/v1/sandboxes", post(body))
      expect(response.status).toBe(201)
    }

    expect(request.mock.calls.map(([, , body]) => body)).toEqual([
      { ...create, projectName: "App", repoUrl: project.repoUrl },
      other,
      restore,
      explicit
    ])
    expect(fleet.machines).not.toHaveBeenCalled()
    expect(fleet.request).not.toHaveBeenCalled()
  })

  it("distinguishes asynchronous destruction from removing an account and its profiles", async () => {
    const request = vi
      .fn<CloudSandboxClient["request"]>()
      .mockResolvedValueOnce({ ...sandbox, state: "destroying" })
      .mockResolvedValueOnce(undefined)
    const server = await managedServer(request)
    const remove = (path: string) => jsonRequest(server, path, { method: "DELETE" })

    expect(await remove("/v1/sandboxes/box")).toMatchObject({
      status: 202,
      body: { id: "box", state: "destroying" }
    })
    expect((await remove("/v1/sandbox-accounts/team%20one?cascade=true")).status).toBe(204)
    expect(request.mock.calls.map(([method, path]) => [method, path])).toEqual([
      ["DELETE", "/api/sandboxes/box"],
      ["DELETE", "/api/sandbox-accounts/team%20one?cascade=true"]
    ])
  })

  it("returns Cloud consent and assignment refusals without falling back to local provisioning", async () => {
    const request = vi
      .fn<CloudSandboxClient["request"]>()
      .mockRejectedValueOnce(new HttpFailure(409, "Agree first", SANDBOX_CONSENT_NEEDED))
      .mockRejectedValueOnce(new CloudSandboxError(409, "This runner is assigned to Codex"))
    const server = await managedServer(request)

    const paused = await jsonRequest(server, "/v1/sandboxes/box/pause", post({}))
    const chosen = await jsonRequest(server, "/v1/sandboxes/box/harness", {
      method: "PUT",
      body: JSON.stringify({ harnessId: "claude-code" })
    })

    expect(paused).toEqual({
      status: 409,
      body: { error: "Agree first", code: SANDBOX_CONSENT_NEEDED }
    })
    expect(chosen).toEqual({ status: 409, body: { error: "This runner is assigned to Codex" } })
    expect(request.mock.calls).toEqual([
      ["POST", "/api/sandboxes/box/pause", {}],
      ["PUT", "/api/sandboxes/box/harness", { harnessId: "claude-code" }]
    ])
  })

  it("keeps provider hosting and importing a personal server's records out of the managed API", async () => {
    const request = vi.fn<CloudSandboxClient["request"]>()
    const server = await managedServer(request)
    const profile = { name: "Mac", provider: "tart", values: {} }

    expect((await jsonRequest(server, "/v1/sandbox-profiles", post(profile))).status).toBe(404)
    expect((await jsonRequest(server, "/v1/sandboxes/import", post({}))).status).toBe(404)
    expect(request).not.toHaveBeenCalled()
  })

  it("wakes a paused Cloud machine by its server ID without a presence lookup", async () => {
    const request = vi
      .fn<CloudSandboxClient["request"]>()
      .mockResolvedValueOnce([
        { ...sandbox, id: "other", machineId: "other-server", power: "paused" },
        { ...sandbox, power: "paused" }
      ])
      .mockResolvedValueOnce({ ...sandbox, power: "waking" })
      .mockResolvedValueOnce([sandbox])
    const service = managedSandboxes(request)

    await service.wakeMachine!("new-server")
    await service.wakeMachine!("new-server")

    expect(request.mock.calls).toEqual([
      ["GET", "/api/sandboxes"],
      ["POST", "/api/sandboxes/box/wake", {}],
      ["GET", "/api/sandboxes"]
    ])
  })

  it("restores only the matching archived workspace from its Cloud record", async () => {
    const archived = { ...sandbox, state: "archived", workspaceId: "saved" }
    const request = vi.fn<CloudSandboxClient["request"]>().mockResolvedValue(archived)
    const service = managedSandboxes(request)

    await service.cloud!.restore("other", "box", "Wrong workspace")
    expect(request.mock.calls).toEqual([["GET", "/api/sandboxes/box"]])

    await service.cloud!.restore("SAVED", "box", "My workspace")

    expect(request).toHaveBeenLastCalledWith("POST", "/api/sandboxes", {
      restoreFrom: "box",
      profileId: FAKE_PROFILE.id,
      projectId: "repo"
    })
  })

  it.each(["start", "retry"])(
    "launches a linked agent on %s with only its sandbox online",
    async (action) => {
      const { services } = await makeServices(machine.id)
      const repoUrl = "https://github.com/example/app.git"
      const project = await run(
        services.db.createProject({ folderPath: "/repo", name: "App", repoUrl })
      )
      const caller = await run(
        services.db.createSession({ projectId: project.id, harnessId: "codex" })
      )
      const agent = { title: "Build", prompt: "Build the app", harness: "codex" }
      const linked = {
        ...sandbox,
        agent: { ...agent, createdByAgentId: caller.id, createdByAgentMachineId: machine.id }
      }
      const started = { agentId: "child", workspaceId: "child-workspace" }
      const recorded = Promise.withResolvers<unknown>()
      const request = vi.fn<CloudSandboxClient["request"]>(async (method, path, body) => {
        switch (`${method} ${path}`) {
          case "POST /api/agents":
            return { sandboxId: sandbox.id, state: "creating" }
          case "POST /api/sandboxes/box/retry":
            return { ...linked, state: "creating" }
          case "POST /api/sandboxes/box/wait":
            return { ...linked, remoteProjectId: "clone" }
          case "POST /api/sandboxes/box/agent":
            recorded.resolve(body)
            return { ...sandbox, ...started }
          default:
            throw new Error(`Unexpected Cloud request: ${method} ${path}`)
        }
      })
      const invoke = vi.fn(async (_deviceId: string, _body: string) => ({
        status: 200,
        body: JSON.stringify({
          result: { content: [{ type: "text", text: JSON.stringify(started) }] }
        })
      }))
      const fleet = {
        machines: () => [presence("new-device", { serverId: "new-server" })],
        request: invoke
      }
      const limited = { harnessId: "codex", configSelections: { mode: "read-only" } }
      const starterOf = (chatId: string) => (chatId === caller.id ? limited : undefined)
      const sandboxes = managedSandboxes(request, { machine, fleet, starterOf })
      const server = await startWithApp({ ...services, sandboxes }, undefined, machine)
      const input = { ...agent, sandbox: FAKE_PROFILE.name, callerAgentId: caller.id }

      if (action === "start") {
        const response = await jsonRequest(server, "/v1/agents", post(input))
        expect(response).toMatchObject({ status: 202, body: { sandboxId: "box" } })
        expect(request).toHaveBeenCalledWith("POST", "/api/agents", {
          ...input,
          callerAgentMachineId: machine.id,
          project: project.id,
          callerDefaults: { harness: "codex", project: { name: "App", repoUrl } }
        })
      } else {
        const response = await jsonRequest(server, "/v1/sandboxes/box/retry", post({}))
        expect(response).toMatchObject({ status: 202, body: { id: "box", state: "creating" } })
      }
      await expect(recorded.promise).resolves.toEqual(started)
      expect(invoke).toHaveBeenCalledOnce()
      const [destination, message] = invoke.mock.calls[0]!
      expect(destination).toBe("new-device")
      expect(JSON.parse(message)).toMatchObject({
        path: "codevisor.agents.start",
        args: {
          ...agent,
          project: "clone",
          checkout: "project",
          callerDefaults: { harness: "codex", configSelections: { mode: "read-only" } }
        },
        origin: { machineId: machine.id, sessionId: caller.id }
      })
    }
  )
})
