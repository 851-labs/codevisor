import { expect, it, vi } from "vitest"

import { runnerUpdateInfo } from "../../src/sandboxes/runner-update.ts"
import { alpha, base, environment, managedFeed } from "./sandbox-runner-test-support.ts"

const running = async () => {
  const setup = await environment()
  await setup.signIn()
  const { id } = await setup.manager.create(setup.request)
  await setup.world.settled()
  const sandbox = await setup.manager.claimWorkspace(id, "durable")
  return { ...setup, sandbox, id, device: sandbox.deviceId! }
}

it("repairs a disconnected runner on the same pod, including a manual wake without live chats", async () => {
  const { world, manager, deps, id, device, sandbox } = await running()
  const exec = vi.spyOn(world.provider, "exec")
  await manager.start(id)
  expect(exec).not.toHaveBeenCalled()
  world.presences.splice(1)
  await manager.recoverRunner(id, device)
  expect(exec).toHaveBeenCalledTimes(1)
  await manager.start(id)
  expect(exec).toHaveBeenCalledTimes(2)
  await manager.tend()
  expect(exec).toHaveBeenCalledTimes(3)
  const current = await deps.records.existing(id)
  expect(current).toMatchObject({ providerMachineId: sandbox.providerMachineId, deviceId: device })
  await deps.records.put({ ...current, power: "paused" })
  await manager.recoverRunner(id, device)
  expect(exec).toHaveBeenCalledTimes(3)
})

it("reconciles a lost update result with the connected runner instead of installing it again", async () => {
  const { world, manager, deps, feed, id, device } = await running()
  const version = "0.1.121-alpha.3142"
  feed.mockImplementation(async () => managedFeed(version))
  const exec = vi.spyOn(world.provider, "exec").mockRejectedValueOnce(new Error("lost response"))
  await manager.updateRunner(id, device, "alpha")
  await world.settled()
  feed.mockImplementation(async () => managedFeed("0.1.121-alpha.3143"))
  const pending = await runnerUpdateInfo(deps, id, device, "alpha")
  expect(pending.lastApply?.state).toBe("draining")
  expect(await manager.updateRunner(id, device, "alpha")).toMatchObject({
    accepted: true,
    targetVersion: version
  })
  feed.mockImplementation(async () => managedFeed(version))
  const index = world.presences.findIndex((p) => p.deviceId === device)
  world.presences[index] = { ...world.presences[index]!, appVersion: version }
  const info = await runnerUpdateInfo(deps, id, device, "alpha")
  expect(info).toMatchObject({ currentVersion: version, updateAvailable: false })
  expect(info.lastApply).toBeUndefined()
  expect((await deps.records.existing(id)).runner?.archiveBase).toBe(base(version))
  expect(await manager.updateRunner(id, device, "alpha")).toEqual({ accepted: false })
  expect(exec).toHaveBeenCalledTimes(1)
})

it("joins simultaneous requests and bounds the wait for a missing result", async () => {
  const { world, manager, deps, feed, id, device } = await running()
  const version = "0.1.121-alpha.3142"
  feed.mockImplementation(async () => managedFeed(version))
  const exec = vi.spyOn(world.provider, "exec").mockRejectedValue(new Error("lost response"))
  const apply = () => manager.updateRunner(id, device, "alpha")
  const results = await Promise.all([apply(), apply()])
  await world.settled()
  expect(results[0]).toMatchObject({ accepted: true, targetVersion: version })
  expect(results[1]).toEqual(results[0])
  expect(exec).toHaveBeenCalledTimes(1)
  await deps.services.runtime.clock.sleep(12 * 60_000)
  const expired = await runnerUpdateInfo(deps, id, device, "alpha")
  expect(expired.lastApply).toMatchObject({
    state: "failed",
    message: expect.stringMatching(/confirm/)
  })
  exec.mockResolvedValueOnce({
    exitCode: 1,
    stdout: "",
    stderr: "private data: No space left on device"
  })
  await apply()
  await world.settled()
  const failed = await runnerUpdateInfo(deps, id, device, "alpha")
  expect(failed.lastApply?.message).toMatch(/space/)
  expect(JSON.stringify(failed)).not.toContain("private data")
})

it("offers the next Alpha to a runner that names itself after the coming release", async () => {
  const { world, manager, deps, request, signIn, feed } = await environment()
  await signIn()
  const { id } = await manager.create(request)
  await world.settled()
  const device = (await deps.records.existing(id)).deviceId!
  const reported = world.presences.find(({ deviceId }) => deviceId === device)!
  Object.assign(reported, { appVersion: alpha.replace(/-alpha\.\d+$/, "") })
  const version = alpha.replace(/\d+$/, (build) => String(Number(build) + 1))
  feed.mockImplementation(async () =>
    Response.json({
      version,
      runnerArchiveBaseURL: base(version),
      runnerProtocol: 1,
      managedServer: true
    })
  )

  await expect(runnerUpdateInfo(deps, id, device, "alpha")).resolves.toMatchObject({
    currentVersion: alpha,
    latestVersion: version,
    updateAvailable: true
  })
  expect((await deps.records.existing(id)).runner?.archiveBase).toBe(base(alpha))
})
