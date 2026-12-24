import { SANDBOX_STATEMENT_VERSION } from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import { cloudChat } from "@codevisor/cloud-db/schema"
import type { FakeProviderOptions } from "@codevisor/sandboxes/core"
import { afterEach, expect, it, vi } from "vitest"

import { runnerCredential, setupForRunner } from "../../src/sandboxes/runner-setup.ts"
import { runnerUpdateInfo } from "../../src/sandboxes/runner-update.ts"
import { recoverLiveRunners } from "../../src/sandboxes/schedule.ts"
import { fakeSandboxWorld } from "./sandbox-test-support.ts"

afterEach(() => vi.unstubAllGlobals())

const alpha = "0.1.121-alpha.3140"
const stable = "0.1.120"
const base = (version: string) => "https://updates.codevisor.dev/updates/v" + version

interface RunnerProvider extends Pick<FakeProviderOptions, "id" | "platform" | "pauses"> {
  readonly images?: boolean
}

const environment = async ({
  id: provider = "daytona",
  platform = "linux",
  pauses,
  images = true
}: RunnerProvider = {}) => {
  const world = await fakeSandboxWorld(pauses, { id: provider, platform })
  const { manager, deps } = world
  if (images) Object.assign(world.provider, { supportsLinuxImage: () => true })
  const feed = vi.fn(async (url: string) => {
    if (url === "https://updates.codevisor.dev/server/alpha.json")
      return Response.json({ version: alpha, runnerArchiveBaseURL: base(alpha), runnerProtocol: 1 })
    if (url === "https://updates.codevisor.dev/server/stable.json")
      return Response.json({ version: stable })
    throw new Error("Unexpected manifest URL")
  })
  vi.stubGlobal("fetch", feed)
  const account = await deps.catalog.createAccount({
    provider,
    values: { apiKey: "dtn_secret" }
  })
  const profile = await deps.catalog.createProfile({
    name: "Test profile",
    provider,
    accountId: account.id,
    values: { size: "small" }
  })
  const request = {
    releaseChannel: "alpha" as const,
    profileId: profile.id,
    projectId: "project-1",
    defersWorkspace: true,
    harnessId: "codex",
    repoUrl: "https://github.com/octocat/Hello-World.git"
  }
  const signIn = async (id = "shared-test", createdAt = 1, credentialId = "test-credential-id") => {
    await deps.environment.replaceGitSignIns([{ host: "github.com", token: "test-git-token" }])
    await deps.environment.merge("harness-shared-accounts", [
      {
        key: id,
        value: {
          harnessId: "codex",
          id,
          label: id,
          createdAt,
          credential: { id: credentialId, key: "a".repeat(43) }
        },
        timestamp: { wallMs: 1, counter: 0, deviceId: "mac" }
      }
    ])
  }
  return { world, manager, deps, request, signIn, feed }
}

it("uses the app's default Codex account, then honors explicit changes only for new runners", async () => {
  const { world, manager, deps, request, signIn } = await environment()
  await signIn()
  await signIn("shared-another", 2, "second-credential-id")
  const start = async () => {
    const { id } = await manager.create(request)
    await world.settled()
    return (await deps.records.existing(id)).runner?.accountId
  }
  const first = await start()
  expect(first).toBe("shared-test")
  await deps.environment.merge("harness-shared-accounts", [
    {
      key: "selected:codex",
      value: { id: "shared-another", automatic: false },
      timestamp: { wallMs: 3, counter: 0, deviceId: "mac" }
    }
  ])
  expect(await start()).toBe("shared-another")
  await expect(runnerCredential(deps.environment, first!, "test-credential-id")).resolves.toEqual({
    id: "test-credential-id",
    key: "a".repeat(43)
  })
  await expect(
    runnerCredential(deps.environment, first!, "second-credential-id")
  ).rejects.toMatchObject({
    status: 403
  })
})

it("only gives the joining runner its setup and keeps its identity across machine loss", async () => {
  const { world, manager, deps, request, signIn, feed } = await environment({
    id: "vercel",
    images: false
  })
  await signIn()
  const setups: Array<Awaited<ReturnType<typeof setupForRunner>>> = []
  const exec = world.provider.exec
  const requests = vi.spyOn(world.provider, "exec").mockImplementation(async (id, command) => {
    const result = await exec(id, command)
    if (command.script.includes("--provision")) {
      const current = (await deps.records.list())[0]!
      await expect(setupForRunner(deps, current.id, "mac-1")).rejects.toMatchObject({ status: 403 })
      setups.push(await setupForRunner(deps, current.id, world.joiningDevice))
    }
    return result
  })
  const { id } = await manager.create(request)
  await world.settled()
  const ready = await deps.records.existing(id)
  expect(ready.error).toBeUndefined()
  expect(ready.state).toBe("ready")
  expect(ready.runner?.projectId).toBe(ready.remoteProjectId)
  expect(ready.runner?.archiveBase).toBe(base(alpha))
  expect(
    world.provider.machines.get(ready.providerMachineId!)?.spec.linuxServerVersion
  ).toBeUndefined()
  await expect(
    runnerCredential(deps.environment, "shared-test", "wrong-credential")
  ).rejects.toMatchObject({ status: 403 })
  await expect(
    runnerCredential(deps.environment, "shared-test", "test-credential-id")
  ).resolves.toEqual({ id: "test-credential-id", key: "a".repeat(43) })
  expect(setups[0]).not.toHaveProperty("credential")
  expect(setups).toEqual([
    expect.objectContaining({
      gitToken: "test-git-token",
      credentialId: "test-credential-id",
      projectId: ready.remoteProjectId,
      chatKey: expect.stringMatching(/^[\w-]{43}$/)
    })
  ])
  const commands = JSON.stringify(requests.mock.calls)
  expect(commands).not.toContain("test-git-token")
  expect(commands).not.toContain("test-credential-id")
  expect(commands).not.toContain(setups[0]!.chatKey)
  expect(requests.mock.calls[1]![1].script).not.toContain("invite-token")
  expect(world.calls).toEqual([])
  await expect(setupForRunner(deps, id, ready.deviceId!)).rejects.toMatchObject({ status: 403 })
  await expect(manager.chooseHarness(id, "claude-code")).rejects.toThrow("Codex")
  await manager.tend()
  expect(world.calls).toEqual([])
  world.presences.splice(1)
  await world.provider.destroy(ready.providerMachineId!)
  world.joiningDevice = "new-device"
  await manager.start(id)
  await world.settled()
  const next = await deps.records.existing(id)
  expect(next.error).toBeUndefined()
  expect(next).toMatchObject({
    state: "ready",
    runner: ready.runner,
    deviceId: "new-device",
    previousDeviceIds: [ready.deviceId]
  })
  expect(setups).toHaveLength(2)
  expect(feed).toHaveBeenCalledTimes(1)
  expect(
    requests.mock.calls.filter(([, command]) => command.script.includes(base(alpha)))
  ).toHaveLength(2)
  expect(setups[1]!.chatKey).toBe(setups[0]!.chatKey)
  await deps.records.remove(id)
  expect(await deps.services.store.secret(deps.userId, "runner-key", id)).toBeUndefined()
})

it("ignores old runner checkpoint requests and never asks a runner to package files", async () => {
  const { world, manager, deps, request, signIn } = await environment()
  await signIn()
  const { id } = await manager.create(request)
  await world.settled()
  const ready = await manager.claimWorkspace(id, "workspace")
  const store = deps.services.store
  const now = deps.services.runtime.clock.now()
  const activity = vi
    .spyOn(store, "runnerActivity")
    .mockResolvedValue({ lastActive: now, lastChat: now, live: false })
  const exec = vi.spyOn(world.provider, "exec")
  await manager.checkpoint(ready.deviceId!)
  await manager.tend()
  activity.mockResolvedValue({ lastActive: now, lastChat: 0, live: true })
  await expect(
    manager.archiveRunnerWorkspace(id, ready.deviceId!, "workspace")
  ).rejects.toMatchObject({ status: 409 })
  await manager.destroy(id)
  await world.settled()
  expect((await deps.records.existing(id)).error).toContain("running chat")
  expect(world.provider.machines.has(ready.providerMachineId!)).toBe(true)
  expect(exec.mock.calls.some(([, command]) => command.script.includes("--saved-work"))).toBe(false)
  expect(await store.archiveInfo(deps.userId, id)).toBeUndefined()
})

it("moves an archived runner and its chat key to another profile without a file archive", async () => {
  const { world, manager, deps, request, signIn } = await environment({ id: "e2b" })
  await signIn()
  const { id } = await manager.create(request)
  await world.settled()
  const ready = await manager.claimWorkspace(id, "workspace")
  const store = deps.services.store
  const key = await store.secret(deps.userId, "runner-key", id)
  const profile = await deps.catalog.createProfile({
    name: "New placement",
    provider: "e2b",
    accountId: ready.accountId!,
    values: {}
  })
  const restore = { projectId: request.projectId, profileId: profile.id, restoreFrom: id }
  const exec = world.provider.exec
  const calls = vi.spyOn(world.provider, "exec").mockImplementation(async (machine, command) => {
    if (command.script.includes("--provision"))
      await expect(manager.create(restore)).rejects.toMatchObject({ status: 409 })
    return exec(machine, command)
  })
  const archive = (device = ready.deviceId!, workspace = "workspace") =>
    manager.archiveRunnerWorkspace(id, device, workspace)
  await expect(archive("stale")).rejects.toMatchObject({ status: 403 })
  await expect(archive(ready.deviceId, "other")).rejects.toMatchObject({ status: 403 })
  await archive()
  await world.settled()
  await expect(archive()).rejects.toMatchObject({ status: 403 })
  expect(await deps.records.existing(id)).toMatchObject({
    state: "archived",
    cloudRecovery: true,
    hasSavedWork: false
  })
  world.joiningDevice = "replacement"
  const fresh = await manager.create(restore)
  await world.settled()
  expect(await deps.records.existing(fresh.id)).toMatchObject({
    state: "ready",
    remoteProjectId: ready.remoteProjectId,
    previousDeviceIds: [ready.deviceId]
  })
  expect(calls.mock.calls.some(([, command]) => command.script.includes("--saved-work"))).toBe(
    false
  )
  expect(await store.workspaces.get(deps.userId, "workspace", fresh.id)).toMatchObject({
    remoteProjectId: ready.remoteProjectId,
    chatKey: key
  })
  expect(await store.archiveInfo(deps.userId, fresh.id)).toBeUndefined()
  expect(await store.secret(deps.userId, "runner-key", fresh.id)).toBe(key)
  expect(await store.secret(deps.userId, "runner-key", id)).toBeUndefined()
})

it("restores existing device-sealed archives once without making another file backup", async () => {
  const { world, manager, deps, request, signIn } = await environment()
  await signIn()
  const { id } = await manager.create(request)
  await world.settled()
  const ready = await deps.records.existing(id)
  await deps.records.put({ ...ready, workspaceId: "legacy", state: "archived", hasSavedWork: true })
  const archive = sealForDevices(
    generateDeviceKeyPair().secretKey,
    [{ deviceId: "replacement", publicKey: generateDeviceKeyPair().publicKey }],
    new Uint8Array([1])
  )
  await deps.services.store.putArchive(deps.userId, id, JSON.stringify(archive))
  world.joiningDevice = "replacement"
  const exec = vi.spyOn(world.provider, "exec")
  const fresh = await manager.create({
    projectId: request.projectId,
    profileId: request.profileId,
    restoreFrom: id
  })
  await world.settled()
  expect(await deps.records.existing(fresh.id)).toMatchObject({
    state: "ready",
    hasSavedWork: false,
    cloudRecovery: true
  })
  const transfers = exec.mock.calls.filter(([, command]) => command.script.includes("--saved-work"))
  expect(transfers).toHaveLength(1)
  expect(JSON.parse(transfers[0]![1].stdin!)).toMatchObject({ archivedId: id })
  expect(await deps.services.store.archiveInfo(deps.userId, fresh.id)).toBeUndefined()
})

it("keeps the same runner when waking a snapshot on a new machine", async () => {
  const { world, manager, deps, request, signIn } = await environment({
    id: "modal",
    pauses: "snapshot"
  })
  await signIn()
  const { id } = await manager.create(request)
  await world.settled()
  const started = await deps.records.existing(id)
  expect(started.runner?.archiveBase).toBe(base(alpha))
  await manager.stop(id)
  await world.settled()
  expect((await deps.records.existing(id)).power).toBe("paused")
  await manager.start(id)
  await world.settled()
  const awake = await deps.records.existing(id)
  expect(awake.power).toBeUndefined()
  expect(awake.providerMachineId).not.toBe(started.providerMachineId)
  expect(awake.runner).toEqual(started.runner)
  expect(awake.deviceId).toBe(started.deviceId)
  expect(world.provider.snapshots.size).toBe(0)
})

it.each(["linux", "darwin"] as const)(
  "selects the runtime by platform for an InstaBox %s scratch project",
  async (platform) => {
    const { world, manager, deps, request, signIn } = await environment({
      id: "instabox",
      platform,
      images: false
    })
    await signIn()
    const { repoUrl: _repo, ...scratch } = request
    const { id } = await manager.create(scratch)
    await world.settled()
    const record = await deps.records.existing(id)
    expect(record.state).toBe("ready")
    if (platform === "linux") expect(record.runner?.archiveBase).toBe(base(alpha))
    else expect(record.runner).toBeUndefined()
  }
)

it("uses the server for older runner archives that cannot connect to the native app", async () => {
  const { world, manager, deps, request, signIn, feed } = await environment()
  await signIn()
  feed.mockResolvedValueOnce(Response.json({ version: alpha, runnerArchiveBaseURL: base(alpha) }))
  const { id } = await manager.create(request)
  await world.settled()
  const record = await deps.records.existing(id)
  expect(record.runner).toBeUndefined()
  expect(record.state).toBe("ready")
  expect(world.provider.machines.get(record.providerMachineId!)?.spec.linuxServerVersion).toBe(
    alpha
  )
})

it.each([
  { id: "daytona", images: true },
  { id: "runpod", images: false }
] as const)(
  "keeps $id on the server until promotion and skips unsupported projects and accounts",
  async (provider) => {
    const { world, manager, deps, request, signIn, feed } = await environment(provider)
    const first = await manager.create(request)
    await world.settled()
    await signIn()
    const second = await manager.create({ ...request, releaseChannel: "stable" })
    await world.settled()
    const third = await manager.create({
      ...request,
      repoUrl: "https://gitlab.com/octocat/Hello-World"
    })
    await world.settled()
    for (const { id } of [first, second, third]) {
      const record = await deps.records.existing(id)
      expect(record.runner).toBeUndefined()
      expect(record.state).toBe("ready")
      expect(await deps.services.store.secret(deps.userId, "runner-key", id)).toBeUndefined()
    }
    const old = await deps.records.existing(second.id)
    expect(world.provider.machines.get(old.providerMachineId!)?.spec.linuxServerVersion).toBe(
      provider.images ? stable : undefined
    )
    const promoted = "0.1.121"
    feed.mockResolvedValueOnce(
      Response.json({ version: promoted, runnerArchiveBaseURL: base(promoted), runnerProtocol: 1 })
    )
    const next = await manager.create({ ...request, releaseChannel: "stable" })
    await world.settled()
    expect(feed).toHaveBeenLastCalledWith(
      "https://updates.codevisor.dev/server/stable.json",
      expect.anything()
    )
    expect(await deps.records.existing(next.id)).toMatchObject({
      state: "ready",
      runner: { archiveBase: base(promoted) }
    })
    expect((await deps.records.existing(second.id)).runner).toBeUndefined()
  }
)

it("updates a running runner in place, pins recovery to the verified release and never wakes paused devices", async () => {
  const { world, manager, deps, request, signIn, feed } = await environment()
  await signIn()
  const { id } = await manager.create(request)
  await world.settled()
  const before = await deps.records.existing(id)
  const device = before.deviceId!
  const version = "0.1.121-alpha.3141"
  feed.mockImplementation(async () =>
    Response.json({ version, runnerArchiveBaseURL: base(version), runnerProtocol: 1 })
  )
  const exec = vi.spyOn(world.provider, "exec")
  await expect(manager.updateRunner(id, "another-device", "alpha")).rejects.toMatchObject({
    status: 409
  })
  await expect(runnerUpdateInfo(deps, id, device, "alpha")).resolves.toMatchObject({
    currentVersion: alpha,
    latestVersion: version,
    updateAvailable: true
  })
  exec.mockResolvedValueOnce({ exitCode: 75, stdout: "", stderr: "" })
  await manager.updateRunner(id, device, "alpha")
  await world.settled()
  await expect(runnerUpdateInfo(deps, id, device, "alpha")).resolves.toMatchObject({
    currentVersion: alpha,
    updateAvailable: true,
    lastApply: { state: "failed" }
  })
  exec.mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
  await expect(manager.updateRunner(id, device, "alpha")).resolves.toMatchObject({
    accepted: true,
    targetVersion: version
  })
  await world.settled()
  expect(await deps.records.existing(id)).toMatchObject({
    deviceId: device,
    providerMachineId: before.providerMachineId,
    runner: { ...before.runner, archiveBase: base(version) }
  })
  await expect(manager.updateRunner(id, device, "alpha")).resolves.toEqual({ accepted: false })
  expect(exec).toHaveBeenCalledTimes(2)
  await deps.records.put({ ...before, power: "paused" })
  await expect(manager.updateRunner(id, device, "alpha")).rejects.toMatchObject({ status: 409 })
  expect(exec).toHaveBeenCalledTimes(2)
})

it.each(["maintenance", "fast recovery"])(
  "recovers an active workspace during %s without an app or a trusted device",
  async (mode) => {
    const { world, manager, deps, request, signIn } = await environment()
    await signIn()
    const { id } = await manager.create(request)
    await world.settled()
    const ready = await manager.claimWorkspace(id, "durable")
    const store = deps.services.store
    const current = await deps.records.existing(id)
    await store.workspaces.rememberBranch(deps.userId, current, "feature/pushed")
    const check = () => recoverLiveRunners(world.db, () => ({ deps, manager }))
    const status = vi.spyOn(world.provider, "status")
    const online = vi.spyOn(deps.account, "presences")
    await world.db.insert(cloudChat).values({
      userId: deps.userId,
      workspaceId: "durable",
      deviceId: ready.deviceId!,
      chatId: crypto.randomUUID(),
      livePromptId: "running",
      updatedAt: Date.now()
    })
    await check()
    expect(online).not.toHaveBeenCalled()
    await store.agree(deps.userId, SANDBOX_STATEMENT_VERSION)
    await check()
    expect(online).toHaveBeenCalledWith("connected")
    expect(status).not.toHaveBeenCalled()
    world.presences.splice(0)
    await check()
    expect(status).toHaveBeenCalledOnce()
    expect((await deps.records.existing(id)).deviceId).toBe(ready.deviceId)
    await deps.records.put({ ...current, power: "paused" })
    await check()
    expect(status).toHaveBeenCalledOnce()
    await deps.records.put(current)
    const calls = vi.spyOn(world.provider, "exec")
    await world.provider.destroy(ready.providerMachineId!)
    world.joiningDevice = "replacement"
    if (mode === "maintenance") await manager.tend()
    else await Promise.all([check(), check()])
    expect(status).toHaveBeenCalledTimes(2)
    await world.settled()
    expect(calls.mock.calls.some(([, command]) => command.script.includes("--saved-work"))).toBe(
      false
    )
    expect(
      calls.mock.calls.find(([, command]) => command.script.includes("--provision"))?.[1].script
    ).toContain("feature/pushed")
    await expect(
      store.workspaces.rememberBranch(deps.userId, current, "stale")
    ).rejects.toMatchObject({ status: 409 })
    expect(await deps.records.existing(id)).toMatchObject({
      state: "ready",
      workspaceId: "durable",
      remoteProjectId: ready.remoteProjectId,
      deviceId: "replacement"
    })
  }
)
