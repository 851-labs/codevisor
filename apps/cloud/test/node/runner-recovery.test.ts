import { expect, it, vi } from "vitest"

import { runnerUpdateInfo } from "../../src/sandboxes/runner-update.ts"
import { base, environment, managedFeed } from "./sandbox-runner-test-support.ts"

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
  expect((await deps.records.existing(id)).runnerUpdate?.state).toBe("failed")
  const index = world.presences.findIndex((p) => p.deviceId === device)
  world.presences[index] = { ...world.presences[index]!, appVersion: version }
  const info = await runnerUpdateInfo(deps, id, device, "alpha")
  expect(info).toMatchObject({ currentVersion: version, updateAvailable: false })
  expect(info.lastApply).toBeUndefined()
  expect((await deps.records.existing(id)).runner?.archiveBase).toBe(base(version))
  expect(await manager.updateRunner(id, device, "alpha")).toEqual({ accepted: false })
  expect(exec).toHaveBeenCalledTimes(1)
})
