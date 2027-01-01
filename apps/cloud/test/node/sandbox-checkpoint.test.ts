import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import { expect, it, vi } from "vitest"

import { withKeptPackages } from "../../src/sandboxes/joined-devices.ts"
import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

const lostAfterTurn = async () => {
  const world = await fakeSandboxWorld()
  const original = await readySandbox(world)
  await world.manager.checkpoint("mac-1")
  expect(world.calls.some((call) => call.path === "/v1/sandbox-archive")).toBe(false)
  await world.manager.checkpoint("sandbox-device")
  const request = world.calls.find((call) => call.path === "/v1/sandbox-archive")?.body
  expect(request).not.toHaveProperty("remoteProjectId")
  expect(request).toMatchObject({
    checkpoint: true,
    workspaceId: original.workspaceId,
    recipients: [{ deviceId: "mac-1" }]
  })
  world.presences.splice(1)
  world.provider.machines.clear()
  world.joiningDevice = "replacement"
  await world.manager.tend()
  const paused = await world.deps.records.existing(original.id)
  expect(paused).toMatchObject({
    state: "ready",
    power: "paused",
    workspaceId: original.workspaceId
  })
  expect(world.provider.machines.size).toBe(0)
  return { world, original }
}

it("restores a vanished sandbox on wake without starting the first prompt again", async () => {
  const { world, original } = await lostAfterTurn()
  const { services, userId, records } = world.deps
  const sealed = sealForDevices(
    generateDeviceKeyPair().secretKey,
    [{ deviceId: "mac-1", publicKey: generateDeviceKeyPair().publicKey }],
    new TextEncoder().encode("{}")
  )
  await services.store.putArchive(userId, original.id, JSON.stringify(sealed))
  const sleep = services.runtime.clock.sleep
  vi.spyOn(services.runtime.clock, "sleep").mockImplementation(async (ms) => {
    if (ms === 3000) {
      const [visible] = await withKeptPackages(
        () => services.store.archivedIds(userId),
        await records.list()
      )
      if (visible?.keptInCloud && visible.deviceId === "replacement") {
        await services.store.addArchiveRecipients(userId, original.id, [
          { deviceId: "replacement", ephemeralPublicKey: "e".repeat(43), key: "k", sender: "s" }
        ])
      }
    }
    await sleep(ms)
  })
  await world.manager.start(original.id)
  await world.settled()
  const ready = await records.existing(original.id)
  expect(ready).toMatchObject({
    state: "ready",
    deviceId: "replacement",
    workspaceId: original.workspaceId,
    agentId: original.agentId
  })
  expect(ready.power).toBeUndefined()
  expect(ready.restoreFrom).toBeUndefined()
  expect(ready.previousDeviceIds).toEqual(["sandbox-device"])
  expect(world.removed).toEqual(["sandbox-device"])
  expect(world.calls.filter((call) => call.path === "/v1/agents")).toHaveLength(1)
  expect(world.calls.filter((call) => call.path === "/v1/sandbox-restore")).toHaveLength(1)
  expect(await services.store.archive(userId, original.id)).toBeDefined()
})

it("detects disk loss while paused and archives the recovery copy on cancellation", async () => {
  const world = await fakeSandboxWorld()
  const original = await readySandbox(world)
  await world.manager.checkpoint("sandbox-device")
  await world.manager.stop(original.id)
  await world.settled()
  world.presences.splice(1)
  world.provider.machines.clear()
  world.joiningDevice = "replacement"
  const setup = await world.manager.start(original.id)
  expect(setup.restoreFrom).toBe(original.id)
  await world.manager.destroy(original.id)
  await world.settled()
  expect(await world.deps.records.existing(original.id)).toMatchObject({
    state: "archived",
    hasSavedChats: true
  })
  expect(await world.deps.services.store.archive(world.deps.userId, original.id)).toBeDefined()
  expect(world.provider.machines.size).toBe(0)
})

it("retains the checkpoint on a failed handoff and releases the unused replacement", async () => {
  const { world, original } = await lostAfterTurn()
  await world.manager.start(original.id)
  await world.settled()
  expect(await world.deps.records.existing(original.id)).toMatchObject({
    state: "failed",
    restoreFrom: original.id,
    replacingDevice: "sandbox-device"
  })
  expect(world.provider.machines.size).toBe(0)
  expect(await world.deps.services.store.archive(world.deps.userId, original.id)).toBeDefined()
  expect(world.calls.filter((call) => call.path === "/v1/agents")).toHaveLength(1)
})

it("catches missed turn notifications once and leaves a live device alone on conflicting provider status", async () => {
  const world = await fakeSandboxWorld()
  const original = await readySandbox(world)
  const agent = { updatedAt: original.createdAt, state: "working" }
  world.agents.push(agent)
  await world.manager.tend()
  expect(world.calls.some((call) => call.path === "/v1/sandbox-archive")).toBe(false)
  agent.state = "idle"
  await world.manager.tend()
  await world.manager.tend()
  expect(world.calls.filter((call) => call.path === "/v1/sandbox-archive")).toHaveLength(1)
  world.provider.machines.clear()
  await world.manager.tend()
  expect((await world.deps.records.existing(original.id)).power).toBeUndefined()
  expect(world.removed).toEqual([])
})

it("leaves an existing backup alone when a periodic checkpoint has no chats", async () => {
  const world = await fakeSandboxWorld()
  const original = await readySandbox(world)
  const { services, userId, records } = world.deps
  await world.manager.checkpoint("sandbox-device")
  const previous = await services.store.archiveInfo(userId, original.id)
  expect(previous).toBeDefined()
  const before = await records.existing(original.id)
  world.saved = { chats: 0, work: false }
  await world.manager.checkpoint("sandbox-device")
  expect(await services.store.archiveInfo(userId, original.id)).toEqual(previous)
  expect(await records.existing(original.id)).toEqual(before)
})

it("does not claim a backup or record an error for a first checkpoint without chats", async () => {
  const world = await fakeSandboxWorld()
  const original = await readySandbox(world)
  const { services, userId, records } = world.deps
  world.saved = { chats: 0, work: false }
  await world.manager.checkpoint("sandbox-device")
  expect(await services.store.archiveInfo(userId, original.id)).toBeUndefined()
  const after = await records.existing(original.id)
  expect(after.backupError).toBeUndefined()
  expect(after.checkpointAt).toBeUndefined()
})
