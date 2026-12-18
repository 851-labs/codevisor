import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import { describe, expect, it, vi } from "vitest"

import { fakeSandboxWorld, readySandbox, type FakeSandboxWorld } from "./sandbox-test-support.ts"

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

  it("starts the agent only once its harness is signed in on the sandbox, not just installed", async () => {
    const world = await fakeSandboxWorld()
    await signedInEnvironment(world)
    world.harnessAuth = ["checking", "checking", "authenticated"]

    await readySandbox(world)

    const order = world.calls
      .filter((call) => call.path === "/v1/harnesses" || call.path === "/v1/agents")
      .map((call) => (call.path === "/v1/harnesses" ? "harnesses" : "start"))
    expect(order).toEqual(["harnesses", "harnesses", "harnesses", "start"])
  })

  it("leaves an agent another machine's agent asked for to that machine, and lets only it record the agent", async () => {
    const world = await fakeSandboxWorld()
    await signedInEnvironment(world)

    const sandbox = await readySandbox(world, {
      createdByAgentId: "parent-agent",
      createdByAgentMachineId: "machine-mac"
    })

    expect(sandbox).toMatchObject({ state: "ready", remoteProjectId: "remote-project" })
    expect(sandbox.agentId).toBeUndefined()
    expect(world.calls.some((call) => call.path === "/v1/agents")).toBe(false)
    await expect(
      world.manager.recordAgent(sandbox.id, "machine-other", { agentId: "child" })
    ).rejects.toThrow("starts from another machine")
    expect(
      await world.manager.recordAgent(sandbox.id, "machine-mac", {
        agentId: "child",
        workspaceId: "WS-9"
      })
    ).toMatchObject({ agentId: "child", workspaceId: "ws-9" })
    await expect(
      world.manager.recordAgent(sandbox.id, "machine-mac", { agentId: "another" })
    ).rejects.toThrow("already has its agent")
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

  it("deletes a pause snapshot once the sandbox has woken from it", async () => {
    const world = await fakeSandboxWorld("snapshot")
    const sandbox = await readySandbox(world)

    await world.manager.stop(sandbox.id)
    await world.settled()
    expect(world.provider.snapshots.size).toBe(1)

    await world.manager.start(sandbox.id)
    await world.settled()

    const woken = await world.deps.records.existing(sandbox.id)
    expect(woken.pausedSnapshot).toBeUndefined()
    expect(woken.leftoverSnapshots).toBeUndefined()
    expect(world.provider.snapshots.size).toBe(0)
  })

  it("keeps a snapshot it couldn't delete on the record, and deletes it on a later check, even once archived", async () => {
    const world = await fakeSandboxWorld("snapshot")
    const sandbox = await readySandbox(world)
    await world.manager.stop(sandbox.id)
    await world.settled()
    world.provider.discarding.refuses = true

    await world.manager.destroy(sandbox.id)
    await world.settled()
    const archived = await world.deps.records.existing(sandbox.id)
    expect(archived.state).toBe("archived")
    expect(archived.leftoverSnapshots).toEqual([...world.provider.snapshots])

    world.provider.discarding.refuses = false
    await world.manager.tend()

    expect(world.provider.snapshots.size).toBe(0)
    expect((await world.deps.records.existing(sandbox.id)).leftoverSnapshots).toBeUndefined()
  })

  it("pauses a sandbox on its own once it has been idle for its profile's pause-after", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)

    world.workspaces = [
      { id: "other", isArchived: true },
      { id: "ws-1", isArchived: false }
    ]
    await world.deps.services.runtime.clock.sleep(31 * 60 * 1000)
    await world.manager.tend()

    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({ power: "paused" })
  })

  it("saves the linked archived workspace before idle pause and retries a failed save", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    world.workspaces = [{ id: "WS-1", isArchived: true }]
    world.archiveStores = false
    await world.deps.services.runtime.clock.sleep(31 * 60 * 1000)

    await world.manager.tend()
    const kept = await world.deps.records.existing(sandbox.id)
    expect(kept.error).toContain("disk full")
    expect(kept.power).toBeUndefined()
    expect(world.provider.machines.size).toBe(1)
    expect(world.removed).toEqual([])

    world.archiveStores = true
    await world.manager.tend()
    await world.manager.tend()

    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
      state: "archived",
      hasSavedChats: true,
      hasSavedWork: true
    })
    expect(world.provider.machines.size).toBe(0)
    expect(world.removed).toEqual(["sandbox-device"])
  })

  it("destroys a sandbox only once its sealed chats and work are stored", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)

    await world.manager.destroy(sandbox.id)
    await world.settled()

    const archived = await world.deps.records.existing(sandbox.id)
    expect(archived).toMatchObject({ state: "archived", hasSavedChats: true, hasSavedWork: true })
    expect(Date.parse(archived.archivedAt ?? "")).not.toBeNaN()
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

  it("finishes a destroy that a restart interrupted while the provider still had the sandbox", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    await world.deps.records.put({
      ...sandbox,
      state: "destroying",
      destroyingSince: "2026-01-01T00:00:00.000Z"
    })

    await world.manager.resumeDestroy(sandbox.id)
    await world.settled()

    const archived = await world.deps.records.existing(sandbox.id)
    expect(archived).toMatchObject({ state: "archived", hasSavedChats: true })
    expect(archived.destroyingSince).toBeUndefined()
    expect(world.provider.machines.size).toBe(0)
    expect(await world.deps.services.store.archive(world.deps.userId, sandbox.id)).toBeDefined()
  })

  it("settles a destroy that a restart interrupted after the provider destroyed it, keeping the stored package", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    await world.manager.destroy(sandbox.id)
    await world.settled()
    await world.deps.records.put({
      ...sandbox,
      state: "destroying",
      destroyingSince: "2026-01-01T00:00:00.000Z"
    })

    await world.manager.resumeDestroy(sandbox.id)
    await world.settled()

    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
      state: "archived",
      hasSavedChats: true
    })
    expect(await world.deps.services.store.archive(world.deps.userId, sandbox.id)).toMatchObject({
      sealed: "sealed-for-your-machines"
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

  it("seals a destroyed sandbox's package to every device on the account, phones included", async () => {
    const world = await fakeSandboxWorld()
    const phone = generateDeviceKeyPair()
    await world.deps.services.store.putDevice(world.deps.userId, {
      deviceId: "phone-1",
      publicKey: phone.publicKey,
      name: "iPhone"
    })
    const sandbox = await readySandbox(world)

    await world.manager.destroy(sandbox.id)
    await world.settled()

    const asked = world.calls.find((call) => call.path === "/v1/sandbox-archive")?.body
    expect(asked).toMatchObject({
      recipients: [
        { deviceId: "mac-1", publicKey: "mac-public-key" },
        { deviceId: "phone-1", publicKey: phone.publicKey }
      ]
    })
    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({ state: "archived" })
  })

  it("with no device key at all, pauses the sandbox and destroys it once a device can keep its chats", async () => {
    const world = await fakeSandboxWorld()
    world.presences.splice(
      world.presences.findIndex((presence) => presence.deviceId === "mac-1"),
      1
    )
    const sandbox = await readySandbox(world)

    await world.manager.destroy(sandbox.id)
    await world.settled()
    const waiting = await world.deps.records.existing(sandbox.id)
    await world.manager.tend()
    const stillWaiting = await world.deps.records.existing(sandbox.id)
    await world.deps.services.store.putDevice(world.deps.userId, {
      deviceId: "phone-1",
      publicKey: generateDeviceKeyPair().publicKey
    })
    await world.manager.tend()
    await world.settled()

    expect(waiting).toMatchObject({ state: "ready", power: "paused", destroyWaitsForDevice: true })
    expect(stillWaiting.destroyWaitsForDevice).toBe(true)
    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({ state: "archived" })
    expect(world.calls.filter((call) => call.path === "/v1/sandbox-archive")).toHaveLength(1)
  })

  it("restores straight from the cloud package once a device has handed it to the new sandbox", async () => {
    const world = await fakeSandboxWorld()
    const original = await readySandbox(world)
    await world.manager.destroy(original.id)
    await world.settled()
    const archivedKeys = generateDeviceKeyPair()
    const sealed = sealForDevices(
      archivedKeys.secretKey,
      [{ deviceId: "phone-1", publicKey: generateDeviceKeyPair().publicKey }],
      new TextEncoder().encode("{}")
    )
    await world.deps.services.store.putArchive(
      world.deps.userId,
      original.id,
      JSON.stringify(sealed)
    )
    await world.deps.services.store.addArchiveRecipients(world.deps.userId, original.id, [
      { deviceId: "sandbox-device", ephemeralPublicKey: "e".repeat(43), key: "k", sender: "s" }
    ])
    const archived = await world.deps.records.existing(original.id)

    const restored = await world.manager.create({
      profileId: archived.profileId ?? "",
      projectId: "ignored",
      restoreFrom: archived.id
    })
    await world.settled()

    expect(await world.deps.records.existing(restored.id)).toMatchObject({
      state: "ready",
      workspaceId: archived.workspaceId,
      restoresWorkspace: true,
      restoreFrom: archived.id,
      projectId: archived.projectId
    })
    expect(world.calls.find((call) => call.path === "/v1/sandbox-restore")?.body).toEqual({
      archivedId: archived.id,
      sandboxId: restored.id,
      remoteProjectId: "remote-project",
      name: archived.name,
      provider: "daytona",
      workspaceId: archived.workspaceId
    })
    expect(await world.deps.records.get(archived.id)).toBeUndefined()
    expect(await world.deps.services.store.archive(world.deps.userId, archived.id)).toBeUndefined()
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

  it("retries a failed sandbox from the same request on a fresh machine, deleting the failed one, and waits until it settles", async () => {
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

    const destroy = world.provider.destroy
    const during = vi.fn()
    vi.spyOn(world.provider, "destroy").mockImplementationOnce(async (id) => {
      during(await world.deps.records.existing(failed.id))
      await destroy(id)
    })
    const retry = await world.manager.retry(failed.id)
    const waited = await world.manager.wait(failed.id, 60_000)
    await world.settled()

    expect(failed.state).toBe("failed")
    expect(retry.state).toBe("creating")
    expect(during).toHaveBeenCalledWith(
      expect.objectContaining({ state: "creating", providerMachineId: failed.providerMachineId })
    )
    expect(waited.id).toBe(failed.id)
    expect([...world.provider.machines.keys()]).toEqual([waited.providerMachineId])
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
