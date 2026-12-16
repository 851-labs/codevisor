import { describe, expect, it, vi } from "vitest"

import { sandboxManager } from "../../src/sandboxes/manager.ts"
import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

const candidate = { workspaceId: "WS-1", deviceId: "sandbox-device" }

const legacyBox = async () => {
  const world = await fakeSandboxWorld("snapshot")
  const sandbox = await readySandbox(world)
  await world.manager.stop(sandbox.id)
  await world.settled()
  const { archiveMigration: _migration, ...legacy } = await world.deps.records.existing(sandbox.id)
  await world.deps.records.put(legacy)
  return { world, id: sandbox.id }
}

describe("paused cloud workspace archive migration", () => {
  it("survives a restart and duplicate app requests, sealing the workspace before removal", async () => {
    const { world, id } = await legacyBox()
    world.workspaces = [{ id: "ws-1", isArchived: true }]

    await world.manager.checkArchive(id, candidate)
    const resumed = sandboxManager(world.deps)
    await resumed.checkArchive(id, candidate)
    await resumed.tend()
    await world.settled()
    await resumed.checkArchive(id, candidate)
    await resumed.tend()
    await world.settled()

    expect(await world.deps.records.existing(id)).toMatchObject({
      state: "archived",
      hasSavedChats: true,
      hasSavedWork: true
    })
    expect(world.removed).toEqual(["sandbox-device"])
    expect(world.provider.machines.size).toBe(0)
    expect(world.provider.snapshots.size).toBe(0)
  })

  it("leaves other devices and workspaces asleep and puts a restored workspace back to sleep just once", async () => {
    const { world, id } = await legacyBox()
    const original = await world.deps.records.existing(id)
    world.workspaces = [{ id: "ws-1", isArchived: false }]

    await world.manager.checkArchive(id, { ...candidate, deviceId: "other" })
    await world.manager.checkArchive(id, { ...candidate, workspaceId: "different" })
    await world.manager.tend()
    await world.settled()
    expect(await world.deps.records.existing(id)).toEqual(original)

    await world.manager.checkArchive(id, candidate)
    await world.manager.tend()
    await world.settled()
    const checked = await world.deps.records.existing(id)
    expect(checked.power).toBe("paused")
    expect(checked.pausedSnapshot).not.toEqual(original.pausedSnapshot)
    await world.manager.checkArchive(id, candidate)
    await world.manager.tend()
    await world.settled()
    expect(await world.deps.records.existing(id)).toEqual(checked)
    expect(world.provider.snapshots.size).toBe(1)
    expect(world.removed).toEqual([])
  })

  it("pauses again if backup fails, then retries after the cooldown", async () => {
    const { world, id } = await legacyBox()
    world.workspaces = [{ id: "ws-1", isArchived: true }]
    world.archiveStores = false
    await world.manager.checkArchive(id, candidate)
    await world.manager.tend()
    await world.settled()
    const failed = await world.deps.records.existing(id)
    expect(failed).toMatchObject({ power: "paused", state: "ready" })
    expect(failed.error).toContain("disk full")
    expect(world.removed).toEqual([])

    world.archiveStores = true
    await world.manager.tend()
    await world.settled()
    expect(await world.deps.records.existing(id)).toEqual(failed)
    await world.deps.services.runtime.clock.sleep(60 * 60 * 1000)
    await world.manager.tend()
    await world.settled()
    expect((await world.deps.records.existing(id)).state).toBe("archived")
  })

  it("does not remove a workspace restored while the archive is being saved", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    world.workspaces = [{ id: "ws-1", isArchived: true }]
    const { store } = world.deps.services
    const save = store.putArchive
    vi.spyOn(store, "putArchive").mockImplementationOnce(async (...args) => {
      await save(...args)
      world.workspaces = [{ id: "ws-1", isArchived: false }]
    })

    await world.manager.tend()
    await world.settled()

    expect((await world.deps.records.existing(sandbox.id)).state).toBe("ready")
    expect(world.removed).toEqual([])
    expect(world.provider.machines.size).toBe(1)
  })

  it("waits for a backup device without waking, then checks the workspace again", async () => {
    const { world, id } = await legacyBox()
    const [mac] = world.presences.splice(0, 1)
    if (mac === undefined) throw new Error("Expected the account Mac")
    await world.manager.checkArchive(id, candidate)
    const queued = await world.deps.records.existing(id)
    await world.manager.tend()
    await world.settled()
    expect(await world.deps.records.existing(id)).toEqual(queued)

    world.presences.push(mac)
    world.workspaces = [{ id: "ws-1", isArchived: true }]
    await world.manager.tend()
    await world.settled()
    expect((await world.deps.records.existing(id)).state).toBe("archived")
  })

  it("rechecks a workspace when resuming an interrupted automatic removal", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    await world.deps.records.put({ ...sandbox, state: "destroying", destroyingForArchive: true })
    world.workspaces = [{ id: "ws-1", isArchived: false }]
    await world.manager.resumeDestroy(sandbox.id)
    await world.settled()
    expect((await world.deps.records.existing(sandbox.id)).state).toBe("ready")
    expect(world.provider.machines.size).toBe(1)
    expect(world.removed).toEqual([])
  })

  it("finishes removing the registration after the provider is gone even if the account disconnects", async () => {
    const { world, id } = await legacyBox()
    world.workspaces = [{ id: "ws-1", isArchived: true }]
    vi.spyOn(world.deps.account, "remove").mockRejectedValueOnce(new Error("disconnected"))
    await world.manager.checkArchive(id, candidate)
    await world.manager.tend()
    await world.settled()
    expect(world.provider.machines.size).toBe(0)
    await world.manager.resumeDestroy(id)
    await world.settled()
    expect(world.removed).toEqual(["sandbox-device"])
    expect(await world.deps.records.existing(id)).toMatchObject({
      state: "archived",
      hasSavedWork: true
    })
  })

  it("a user waking the sandbox supersedes a queued migration", async () => {
    const { world, id } = await legacyBox()
    world.workspaces = [{ id: "ws-1", isArchived: false }]
    await world.manager.checkArchive(id, candidate)
    await world.manager.start(id)
    await world.settled()
    await world.manager.tend()
    await world.settled()
    expect((await world.deps.records.existing(id)).power).toBeUndefined()
    expect(world.provider.machines.size).toBe(1)
  })
})
