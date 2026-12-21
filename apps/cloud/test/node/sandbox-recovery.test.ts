import { expect, it, vi } from "vitest"

import { sandboxManager } from "../../src/sandboxes/manager.ts"
import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

const interrupted = async () => {
  const world = await fakeSandboxWorld()
  const ready = await readySandbox(world)
  const {
    deviceId: _device,
    machineId: _machine,
    remoteProjectId: _project,
    workspaceId: _workspace,
    agentId: _agent,
    ...rest
  } = ready
  const setup = {
    ...rest,
    state: "bootstrapping" as const,
    platform: "win32" as const,
    provisionId: "attempt",
    setupOwner: "old-worker",
    steps: [
      { stage: "create" as const, startedAt: ready.createdAt, endedAt: ready.createdAt },
      { stage: "install" as const, startedAt: ready.createdAt, endedAt: ready.createdAt },
      { stage: "signIn" as const, startedAt: ready.createdAt }
    ]
  }
  await world.deps.records.put(setup)
  world.calls.length = 0
  return { world, setup, manager: sandboxManager(world.deps) }
}

it("takes over a redeemed sign-in once, using the same VM and original request", async () => {
  const { world, setup, manager } = await interrupted()
  const invite = vi.spyOn(world.deps.account, "invite")
  const create = vi.spyOn(world.provider, "create")
  await manager.tend()
  await world.settled()
  expect((await world.deps.records.existing(setup.id)).state).toBe("bootstrapping")
  await world.deps.services.runtime.clock.sleep(90_000)
  await Promise.all([manager.tend(), world.manager.tend()])
  await world.settled()
  const ready = await world.deps.records.existing(setup.id)
  expect(ready).toMatchObject({
    state: "ready",
    deviceId: "sandbox-device",
    providerMachineId: setup.providerMachineId
  })
  expect(ready).not.toHaveProperty("setupOwner")
  expect(ready.steps?.map((step) => step.stage)).toEqual([
    "create",
    "install",
    "signIn",
    "sync",
    "clone"
  ])
  expect(ready.steps?.every((step) => step.endedAt)).toBe(true)
  expect(world.calls.filter((call) => call.path === "/v1/agents")).toHaveLength(1)
  expect(create).not.toHaveBeenCalled()
  expect(invite).not.toHaveBeenCalled()
})

it("releases a cancelled orphan including its redeemed device without continuing setup", async () => {
  const { world, setup, manager } = await interrupted()
  await manager.destroy(setup.id)
  await world.deps.services.runtime.clock.sleep(90_000)
  await manager.tend()
  await world.settled()
  expect(await world.deps.records.get(setup.id)).toBeUndefined()
  expect(world.provider.machines.size).toBe(0)
  expect(world.removed).toEqual(["sandbox-device"])
  expect(world.calls).toHaveLength(0)
})

it("keeps a live owner and rejects a late write from the old worker after takeover", async () => {
  const { world, setup, manager } = await interrupted()
  const { services, userId, records } = world.deps
  const lease = { userId, id: setup.id, owner: setup.setupOwner }
  await services.runtime.clock.sleep(50_000)
  expect(await services.store.setups.renew(lease)).toBe(true)
  await services.runtime.clock.sleep(50_000)
  await manager.tend()
  await world.settled()
  expect((await records.existing(setup.id)).setupOwner).toBe(lease.owner)
  await services.runtime.clock.sleep(20_000)
  await manager.tend()
  await world.settled()
  expect(await services.store.setups.renew(lease)).toBe(false)
  await expect(services.store.setups.save(lease, setup)).rejects.toThrow("another worker")
  expect((await records.existing(setup.id)).state).toBe("ready")
})

it("finds the provider VM by its attempt tag if the worker died before saving its ID", async () => {
  const { world, setup, manager } = await interrupted()
  const machine = world.provider.machines.get(setup.providerMachineId ?? "")
  if (!machine) throw new Error("Expected a VM")
  const { providerMachineId: _vm, ...before } = setup
  await world.deps.records.put({
    ...before,
    platform: "linux",
    provisionId: machine.spec.tags.machine,
    state: "creating",
    steps: [{ stage: "create", startedAt: setup.createdAt }]
  })
  world.redeemed.clear()
  await world.deps.services.runtime.clock.sleep(90_000)
  await manager.tend()
  await world.settled()
  expect(await world.deps.records.existing(setup.id)).toMatchObject({
    state: "ready",
    providerMachineId: setup.providerMachineId
  })
  expect(world.provider.machines.size).toBe(1)
})

it("follows the original clone through a cloud restart and extends the running VM lease", async () => {
  const { world, setup, manager } = await interrupted()
  const { clock } = world.deps.services.runtime
  await world.deps.records.put({
    ...setup,
    state: "cloning",
    deviceId: "sandbox-device",
    setupAction: "placing",
    cloneId: "clone",
    expiresAt: new Date(clock.now() + 60 * 60_000).toISOString(),
    steps: [
      ...setup.steps,
      { stage: "sync", startedAt: setup.createdAt, endedAt: setup.createdAt },
      { stage: "clone", startedAt: setup.createdAt }
    ]
  })
  await clock.sleep(45 * 60_000)
  vi.spyOn(world.provider, "exec")
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce({
      exitCode: 0,
      stdout: JSON.stringify({ cloneId: "clone", progress: { stage: "receiving", percent: 76 } }),
      stderr: ""
    })
  await manager.tend()
  await world.settled()
  const result = await world.deps.records.existing(setup.id)
  expect(result).toMatchObject({ state: "ready", remoteProjectId: "remote-project" })
  expect(result.cloneId).toBeUndefined()
  expect(world.provider.keptAlive.at(-1)?.untilMs).toBeGreaterThan(clock.now() + 15 * 60_000)
  const log = await world.deps.services.store.log(world.deps.userId, setup.id, 100)
  expect(log.map((entry) => entry.line)).toContain("Receiving objects 76%")
  expect(world.calls.filter(({ path }) => path.startsWith("/v1/projects/from-git"))).toEqual([
    { method: "GET", path: "/v1/projects/from-git/clone", body: undefined }
  ])
})

it("does not replay an agent launch or clone after the VM saved the resulting IDs", async () => {
  const { world, setup, manager } = await interrupted()
  await world.deps.records.put({
    ...setup,
    state: "cloning",
    deviceId: "sandbox-device",
    machineId: "sandbox-server",
    remoteProjectId: "placed",
    agentId: "existing-agent",
    steps: [
      ...setup.steps,
      { stage: "sync", startedAt: setup.createdAt, endedAt: setup.createdAt },
      { stage: "clone", startedAt: setup.createdAt }
    ]
  })
  await world.deps.services.runtime.clock.sleep(90_000)
  await manager.tend()
  await world.settled()
  expect(await world.deps.records.existing(setup.id)).toMatchObject({
    state: "ready",
    remoteProjectId: "placed",
    agentId: "existing-agent"
  })
  expect(world.calls).toHaveLength(0)
})

it("checks for a completed Windows installer before sending a fresh invite", async () => {
  const { world, setup, manager } = await interrupted()
  await world.deps.records.put({
    ...setup,
    platform: "win32",
    steps: [...setup.steps.slice(0, 1), { stage: "install", startedAt: setup.createdAt }]
  })
  const invite = vi.spyOn(world.deps.account, "invite")
  const exec = vi
    .spyOn(world.provider, "exec")
    .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "missing marker" })
  await world.deps.services.runtime.clock.sleep(90_000)
  await manager.tend()
  await world.settled()
  expect(exec.mock.calls[0]?.[1].script).toContain("installed.ok")
  expect(invite).not.toHaveBeenCalled()
  expect((await world.deps.records.existing(setup.id)).error).toContain("Windows installation")
  expect(world.provider.machines.size).toBe(0)
})

it("does not post a second prompt when the cloud lost the result of starting an agent", async () => {
  const { world, setup, manager } = await interrupted()
  await world.deps.records.put({
    ...setup,
    state: "cloning",
    deviceId: "sandbox-device",
    remoteProjectId: "placed",
    setupAction: "starting"
  })
  await world.deps.services.runtime.clock.sleep(90_000)
  await manager.tend()
  await world.settled()
  expect((await world.deps.records.existing(setup.id)).state).toBe("failed")
  expect(world.calls).toHaveLength(0)
})

it("resumes from the guest installer marker without running setup twice", async () => {
  const { world, setup, manager } = await interrupted()
  world.redeemed.clear()
  await world.deps.records.put({
    ...setup,
    steps: [...setup.steps.slice(0, 1), { stage: "install", startedAt: setup.createdAt }]
  })
  world.provider.execs.length = 0
  await world.deps.services.runtime.clock.sleep(90_000)
  await manager.tend()
  await world.settled()
  const commands = world.provider.execs.map((entry) => entry.request.script)
  expect(commands[0]).toContain("installed.ok")
  expect(commands[1]).toContain("/v1/cloud/connect")
  expect(commands.join(" ")).not.toContain("setup-windows.ps1")
  expect((await world.deps.records.existing(setup.id)).state).toBe("ready")
})

it("finishes an interrupted Linux sync alongside the original clone and launches once", async () => {
  const { world, setup, manager } = await interrupted()
  const { records, services } = world.deps
  await records.put({
    ...setup,
    platform: "linux",
    state: "cloning",
    deviceId: "sandbox-device",
    setupAction: "placing",
    cloneId: "clone",
    steps: [
      { stage: "sync", startedAt: setup.createdAt },
      { stage: "clone", startedAt: setup.createdAt }
    ]
  })
  await services.runtime.clock.sleep(90_000)
  await manager.tend()
  await world.settled()
  const result = await records.existing(setup.id)
  expect(result).toMatchObject({ state: "ready", remoteProjectId: "remote-project" })
  expect(result.steps).toEqual([
    { stage: "sync", startedAt: setup.createdAt, endedAt: expect.any(String) },
    { stage: "clone", startedAt: setup.createdAt, endedAt: expect.any(String) }
  ])
  const paths = world.calls.map((call) => call.path)
  expect(paths.filter((path) => path.startsWith("/v1/projects/from-git"))).toEqual([
    "/v1/projects/from-git/clone"
  ])
  expect(paths).toContain("/v1/sync/harnesses/reconcile")
  expect(paths.filter((path) => path === "/v1/agents")).toHaveLength(1)
})
