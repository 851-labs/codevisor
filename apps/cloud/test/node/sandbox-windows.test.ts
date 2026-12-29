import { DAYTONA_DEFINITION } from "@codevisor/sandboxes/core"
import { afterEach, expect, it, vi } from "vitest"

import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

afterEach(() => vi.unstubAllGlobals())

const windowsSandbox = async () => {
  const world = await fakeSandboxWorld()
  const create = world.provider.create.bind(world.provider)
  vi.spyOn(world.provider, "create").mockImplementation(async (...args) => ({
    ...(await create(...args)),
    platform: "win32"
  }))
  Object.assign(world.provider.definition, { profileFields: DAYTONA_DEFINITION.profileFields })
  const account = await world.deps.catalog.createAccount({
    provider: "daytona",
    label: "Test",
    values: { apiKey: "dtn_secret" }
  })
  const profile = await world.deps.catalog.createProfile({
    name: "Windows",
    provider: "daytona",
    accountId: account.id,
    values: { platform: "win32" }
  })
  const start = (releaseChannel?: "alpha" | "stable", harnessId?: string) =>
    world.manager.create({
      ...(releaseChannel ? { releaseChannel } : {}),
      ...(harnessId ? { harnessId } : {}),
      profileId: profile.id,
      projectId: "project-1",
      projectName: "Hello-World",
      repoUrl: "https://github.com/octocat/Hello-World.git"
    })
  return { world, start }
}

it("sends the Windows environment with every configured harness in one provider command", async () => {
  const { world, start } = await windowsSandbox()
  release()
  const timestamp = { wallMs: 1, counter: 0, deviceId: "mac" }
  await world.deps.environment.merge(
    "harnesses",
    ["codex", "claude-code", "devin"].map((key) => ({
      key,
      timestamp,
      value: { installed: true, enabled: true }
    }))
  )
  await world.deps.environment.replaceGitSignIns([{ host: "github.com", token: "ghp_private" }])
  const sandbox = await start(undefined, "codex")
  await world.settled()
  expect(await world.deps.records.existing(sandbox.id)).toMatchObject({ state: "ready" })
  const commands = world.provider.execs.map(({ request }) => request)
  const sync = commands.filter(({ stdin }) => stdin?.includes("ghp_private"))
  expect(sync).toHaveLength(1)
  expect(sync[0]?.script).not.toContain("ghp_private")
  expect(sync[0]?.stdin).toContain("codex")
  expect(sync[0]?.stdin).toContain("devin")
  expect(sync[0]?.stdin).toContain("claude-code")
  expect(sync[0]?.stdin).toContain("/v1/sync/skills/reconcile")
  expect(sync[0]?.stdin).toContain("/v1/sync/harnesses/reconcile")
  expect(sync[0]?.stdin).toContain("/v1/sync/mcps")
})

it("honors a harness change during sign-in and another after the VM is ready", async () => {
  const { world, start } = await windowsSandbox()
  release()
  await world.deps.environment.merge(
    "harnesses",
    ["codex", "claude-code"].map((key) => ({
      key,
      value: { installed: true, enabled: true },
      timestamp: { wallMs: 1, counter: 0, deviceId: "mac" }
    }))
  )
  const invite = world.deps.account.invite
  let id = ""
  vi.spyOn(world.deps.account, "invite").mockImplementationOnce(async (...args) => {
    await world.manager.chooseHarness(id, "claude-code")
    return invite(...args)
  })
  const sandbox = await start(undefined, "codex")
  id = sandbox.id
  await world.settled()
  expect(await world.deps.records.existing(id)).toMatchObject({
    state: "ready",
    harnessId: "claude-code"
  })
  const inputs = () => world.provider.execs.map(({ request }) => request.stdin).join("")
  expect(inputs()).toContain("claude-code")
  expect(inputs()).toContain("codex")
  await world.manager.chooseHarness(id, "codex")
  expect((await world.deps.records.existing(id)).harnessId).toBe("codex")
})

it("checks the Windows release before buying a VM or minting a machine invite", async () => {
  const { world, start } = await windowsSandbox()
  const create = vi.spyOn(world.provider, "create")
  const invite = vi.spyOn(world.deps.account, "invite")
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ targets: {} })))
  const sandbox = await start()
  await world.settled()

  expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
    state: "failed",
    error: expect.stringContaining("Windows x64 server")
  })
  expect(create).not.toHaveBeenCalled()
  expect(invite).not.toHaveBeenCalled()
})

it("shows sign-in once Windows installation finishes even if joining the account fails", async () => {
  const { world, start } = await windowsSandbox()
  release()
  vi.spyOn(world.deps.account, "invite").mockRejectedValue(new Error("Invite unavailable"))
  const sandbox = await start()
  await world.settled()
  const failed = await world.deps.records.existing(sandbox.id)
  expect(failed.error).toBe("Invite unavailable")
  expect(failed.steps?.slice(-2)).toEqual([
    expect.objectContaining({ stage: "install", endedAt: expect.any(String) }),
    { stage: "signIn", startedAt: expect.any(String) }
  ])
})

const release = () => {
  const archiveURL = "https://updates.codevisor.dev/build/codevisor-server-windows-x64.tar.gz"
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ targets: { "windows-x64": { archiveURL } } }))
      .mockResolvedValueOnce(new Response("ab".repeat(32)))
  )
}

it("cancels while the provider is still creating a VM and never boots the abandoned server", async () => {
  const { world, start } = await windowsSandbox()
  release()
  const create = world.provider.create.bind(world.provider)
  let cancellation: string | undefined
  let id = ""
  vi.spyOn(world.provider, "create").mockImplementationOnce(async (...args) => {
    cancellation = (await world.manager.destroy(id)).state
    return create(...args)
  })
  const sandbox = await start()
  id = sandbox.id
  await world.settled()
  expect(cancellation).toBe("destroying")
  expect(world.provider.execs).toHaveLength(0)
  expect(world.provider.machines.size).toBe(0)
  expect(await world.deps.records.get(sandbox.id)).toBeUndefined()
})

it("finds only this attempt's VM when the provider fails before returning its ID", async () => {
  const { world, start } = await windowsSandbox()
  release()
  const create = world.provider.create.bind(world.provider)
  vi.spyOn(world.provider, "create").mockImplementationOnce(async (spec, options) => {
    await create({ ...spec, tags: { ...spec.tags, machine: "unrelated" } }, options)
    await create(spec, options)
    throw new Error("daemon not ready")
  })
  const sandbox = await start()
  await world.settled()
  expect([...world.provider.machines.values()].map((vm) => vm.spec.tags.machine)).toEqual([
    "unrelated"
  ])
  expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
    state: "failed",
    error: "daemon not ready"
  })
})

it("retries failed cleanup during tending and preserves the original setup error", async () => {
  const { world, start } = await windowsSandbox()
  release()
  vi.spyOn(world.deps.account, "invite").mockRejectedValue(new Error("Invite unavailable"))
  const destroy = vi.spyOn(world.provider, "destroy").mockRejectedValueOnce(new Error("offline"))
  const sandbox = await start()
  await world.settled()
  expect(world.provider.machines.size).toBe(1)
  await world.manager.tend()
  await world.settled()
  expect(world.provider.machines.size).toBe(0)
  await world.manager.tend()
  await world.settled()
  expect(destroy).toHaveBeenCalledTimes(2)
  expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
    state: "failed",
    error: "Invite unavailable"
  })
})

it("keeps a destroy request that arrives during a provider health check", async () => {
  const world = await fakeSandboxWorld()
  const sandbox = await readySandbox(world)
  vi.spyOn(world.provider, "status").mockImplementationOnce(async () => {
    await world.manager.destroy(sandbox.id)
    return { state: "running" }
  })
  await world.manager.tend()
  await world.settled()
  expect(world.provider.machines.size).toBe(0)
  expect((await world.deps.records.existing(sandbox.id)).state).toBe("archived")
})

it("checks the Alpha release before buying a Linux VM and keeps the channel on retry", async () => {
  const world = await fakeSandboxWorld()
  const create = vi.spyOn(world.provider, "create")
  const settings = (value: string, wallMs: number) =>
    world.deps.environment.merge("settings", [
      { key: "updateChannel", value, timestamp: { wallMs, counter: 0, deviceId: "device" } }
    ])
  await settings("alpha", 1)
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ version: "0.1.121-alpha.3139" }))
  vi.stubGlobal("fetch", fetcher)
  const failed = await readySandbox(world)
  expect(failed.state).toBe("failed")
  expect(create).not.toHaveBeenCalled()
  await settings("stable", 2)
  await world.manager.retry(failed.id)
  await world.settled()
  expect((await world.deps.records.existing(failed.id)).state).toBe("ready")
  expect(world.provider.execs[0]?.request.script).toContain(
    "CODEVISOR_VERSION='0.1.121-alpha.3139'"
  )
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it.each([
  [undefined, "alpha", "alpha"],
  ["stable", "alpha", "stable"],
  ["alpha", "stable", "alpha"],
  [undefined, "unknown", "stable"]
] as const)(
  "uses request %s and synced preference %s to select the %s release",
  async (requested, synced, expected) => {
    const { world, start } = await windowsSandbox()
    await world.deps.environment.merge("settings", [
      {
        key: "updateChannel",
        value: synced,
        timestamp: { wallMs: 1, counter: 0, deviceId: "device" }
      }
    ])
    const fetcher = vi.fn().mockResolvedValue(Response.json({ targets: {} }))
    vi.stubGlobal("fetch", fetcher)
    const log = vi.spyOn(world.deps, "log")
    const sandbox = await start(requested)
    await world.settled()
    expect(log).toHaveBeenCalledWith(sandbox.id, [
      `Checking the Windows server release (${expected})`
    ])
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://updates.codevisor.dev/server/${expected}.json`)
  }
)
