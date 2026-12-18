import { DAYTONA_DEFINITION } from "@codevisor/sandboxes/core"
import { afterEach, expect, it, vi } from "vitest"

import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

afterEach(() => vi.unstubAllGlobals())

const windowsSandbox = async () => {
  const world = await fakeSandboxWorld()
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
  const start = () =>
    world.manager.create({
      profileId: profile.id,
      projectId: "project-1",
      projectName: "Hello-World",
      repoUrl: "https://github.com/octocat/Hello-World.git"
    })
  return { world, start }
}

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
