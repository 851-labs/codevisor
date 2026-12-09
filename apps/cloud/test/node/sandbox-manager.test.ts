import { describe, expect, it, vi } from "vitest"

import { fakeSandboxWorld, type FakeSandboxWorld } from "./sandbox-test-support.ts"

const signedInEnvironment = async (world: FakeSandboxWorld) => {
  await world.deps.environment.merge("harness-shared-accounts", [
    {
      key: "shared-claude-1",
      value: {
        id: "shared-claude-1",
        harnessId: "claude-code",
        label: "me@example.test",
        createdAt: 1,
        credential: { id: "credential-0123456789", key: "k".repeat(43) }
      },
      timestamp: { wallMs: 1, counter: 0, deviceId: "mac-1" }
    }
  ])
  await world.deps.environment.merge("mcps", [
    {
      key: "linear",
      value: { name: "Linear", env: { LINEAR_API_KEY: "lin_secret" } },
      timestamp: { wallMs: 1, counter: 0, deviceId: "mac-1" }
    }
  ])
  await world.deps.environment.replaceGitSignIns([{ host: "github.com", token: "ghp_secret" }])
}

const readySandbox = async (world: FakeSandboxWorld) => {
  const account = await world.deps.catalog.createAccount({
    provider: "daytona",
    label: "Work",
    values: { apiKey: "dtn_secret" }
  })
  const profile = await world.deps.catalog.createProfile({
    name: "Small",
    provider: "daytona",
    accountId: account.id,
    values: { size: "small", pauseAfter: "30" }
  })
  const created = await world.manager.create({
    profileId: profile.id,
    projectId: "project-1",
    projectName: "Hello-World",
    repoUrl: "https://github.com/octocat/Hello-World.git",
    agent: { prompt: "Fix the README", title: "Readme", harness: "codex" }
  })
  await world.settled()
  return world.deps.records.existing(created.id)
}

describe("the cloud sandbox manager", { timeout: 30_000 }, () => {
  it("sets up a sandbox with nothing of the user's online: installs, joins, copies the environment, clones and starts the agent", async () => {
    const world = await fakeSandboxWorld()
    await signedInEnvironment(world)

    const sandbox = await readySandbox(world)

    expect(sandbox).toMatchObject({
      state: "ready",
      createdOn: "codevisor-cloud",
      deviceId: "sandbox-device",
      machineId: "sandbox-server",
      remoteProjectId: "remote-project",
      agentId: "agent-1",
      workspaceId: "ws-1"
    })
    expect(sandbox.steps?.map((step) => step.stage)).toEqual([
      "create",
      "install",
      "signIn",
      "sync",
      "clone"
    ])
    expect(sandbox.steps?.every((step) => step.endedAt !== undefined)).toBe(true)
    const pushed = world.calls.filter((call) => call.method === "PUT").map((call) => call.path)
    expect(pushed).toContain("/v1/sync/settings")
    expect(pushed).toContain("/v1/git/auth/sign-ins")
    expect(JSON.stringify(world.calls)).toContain("lin_secret")
    expect(JSON.stringify(world.calls)).toContain("ghp_secret")
  })

  it("never gives a sandbox the key that opens a sign-in, only a pointer to ask Codevisor Cloud", async () => {
    const world = await fakeSandboxWorld()
    await signedInEnvironment(world)

    await readySandbox(world)

    const shared = world.calls.find((call) => call.path === "/v1/sync/harness-shared-accounts")
    expect(JSON.stringify(shared?.body)).not.toContain("k".repeat(43))
    expect(shared?.body).toMatchObject({
      entries: [{ value: { credential: { id: "credential-0123456789", cloud: true } } }]
    })
  })

  it("pauses and wakes a sandbox through the provider interface", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)

    await world.manager.stop(sandbox.id)
    await world.settled()
    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({ power: "paused" })
    expect(world.provider.machines.get(sandbox.providerMachineId ?? "")?.state).toBe("stopped")

    await world.manager.start(sandbox.id)
    await world.settled()
    const woken = await world.deps.records.existing(sandbox.id)
    expect(woken.power).toBeUndefined()
    expect(world.provider.machines.get(woken.providerMachineId ?? "")?.state).toBe("running")
  })

  it("pauses a sandbox on its own once it has been idle for its profile's pause-after", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)

    await world.deps.services.runtime.clock.sleep(31 * 60 * 1000)
    await world.manager.tend()

    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({ power: "paused" })
  })

  it("destroys a sandbox only once its sealed chats and work are stored", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)

    await world.manager.destroy(sandbox.id)
    await world.settled()

    const archived = await world.deps.records.existing(sandbox.id)
    expect(archived).toMatchObject({ state: "archived", hasSavedChats: true, hasSavedWork: true })
    expect(archived.deviceId).toBeUndefined()
    expect(await world.deps.services.store.archive(world.deps.userId, sandbox.id)).toMatchObject({
      sealed: "sealed-for-your-machines"
    })
    expect(world.provider.machines.size).toBe(0)
    expect(world.removed).toEqual(["sandbox-device"])
    expect(world.calls.find((call) => call.path === "/v1/sandbox-archive")?.body).toMatchObject({
      sandboxId: sandbox.id,
      name: sandbox.name,
      provider: "daytona",
      workspaceId: "ws-1",
      remoteProjectId: "remote-project",
      recipients: [{ deviceId: "mac-1", publicKey: "mac-public-key" }]
    })
  })

  it("keeps no package for a sandbox that had nothing to save, since no machine will ever claim it", async () => {
    const world = await fakeSandboxWorld()
    world.saved = { chats: 0, work: false }
    const sandbox = await readySandbox(world)

    await world.manager.destroy(sandbox.id)
    await world.settled()

    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
      state: "archived",
      hasSavedChats: false,
      hasSavedWork: false
    })
    expect(await world.deps.services.store.archive(world.deps.userId, sandbox.id)).toBeUndefined()
  })

  it("wakes a paused sandbox to save its chats, and keeps showing it as being destroyed", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    await world.manager.stop(sandbox.id)
    await world.settled()
    const put = vi.spyOn(world.deps.records, "put")

    await world.manager.destroy(sandbox.id)
    await world.settled()
    const states = put.mock.calls.map(([record]) => record.state)

    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
      state: "archived",
      hasSavedChats: true
    })
    expect(states.at(-2)).toBe("destroying")
  })

  it("forgets an archived sandbox only once its package has reached one of your machines", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    await world.manager.destroy(sandbox.id)
    await world.settled()

    await expect(world.manager.destroy(sandbox.id)).rejects.toThrow("haven't reached")
    await world.deps.services.store.removeArchive(world.deps.userId, sandbox.id)
    await world.manager.destroy(sandbox.id)

    expect(await world.deps.records.get(sandbox.id)).toBeUndefined()
  })

  it("keeps a sandbox, and says why, when its package can't be stored", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    world.archiveStores = false

    await world.manager.destroy(sandbox.id)
    await world.settled()

    const kept = await world.deps.records.existing(sandbox.id)
    expect(kept.state).toBe("ready")
    expect(kept.error).toContain("nothing was destroyed")
    expect(kept.error).toContain("disk full")
    expect(world.provider.machines.size).toBe(1)
    expect(world.removed).toEqual([])
  })

  it("fails setup clearly when the sandbox never joins the account", async () => {
    const world = await fakeSandboxWorld()
    world.deps.services.runtime.detach(Promise.resolve())
    const original = world.deps.account.presences
    Object.assign(world.deps.account, {
      presences: async () =>
        (await original()).filter((presence) => presence.deviceId !== "sandbox-device")
    })

    const sandbox = await readySandbox(world)

    expect(sandbox.state).toBe("failed")
    expect(sandbox.error).toContain("never came online")
  })

  it("retries a failed sandbox from the same request, and waits until it settles", async () => {
    const world = await fakeSandboxWorld()
    const original = world.deps.account.presences
    Object.assign(world.deps.account, {
      presences: async () =>
        (await original()).filter((presence) => presence.deviceId !== "sandbox-device")
    })
    const failed = await readySandbox(world)
    Object.assign(world.deps.account, { presences: original })
    world.presences.splice(
      world.presences.findIndex((presence) => presence.deviceId === "sandbox-device"),
      1
    )

    await world.manager.retry(failed.id)
    const waited = await world.manager.wait(failed.id, 60_000)
    await world.settled()

    expect(failed.state).toBe("failed")
    expect(waited.id).toBe(failed.id)
    expect(await world.deps.records.existing(failed.id)).toMatchObject({
      state: "ready",
      repoUrl: failed.repoUrl
    })
    await expect(world.manager.retry(failed.id)).rejects.toThrow("hasn't failed")
  })

  it("lets a ready sandbox claim one workspace, and only one", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    const { workspaceId: _claimed, ...bare } = sandbox
    await world.deps.records.put(bare)

    expect((await world.manager.claimWorkspace(sandbox.id, "WS-2")).workspaceId).toBe("ws-2")
    await expect(world.manager.claimWorkspace(sandbox.id, "ws-3")).rejects.toThrow(
      "can't move to another workspace"
    )
  })
})
