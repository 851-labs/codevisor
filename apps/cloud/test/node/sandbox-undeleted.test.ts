import { describe, expect, it } from "vitest"

import { fakeSandboxWorld, readySandbox, type FakeSandboxWorld } from "./sandbox-test-support.ts"

const HOUR = 60 * 60 * 1000
const archived = [{ id: "ws-1", isArchived: true }]
const broughtBack = [{ id: "ws-1", isArchived: false }]

const refusingWorld = async (pauses: "in-place" | "snapshot" = "in-place") => {
  const world = await fakeSandboxWorld(pauses)
  const { id } = await readySandbox(world)
  const { destroy } = world.provider
  let refuses = true
  let attempts = 0
  Object.assign(world.provider, {
    destroy: async (machine: string) => {
      attempts += 1
      if (refuses) throw new Error("missing permission: delete")
      await destroy(machine)
    }
  })
  return {
    world,
    id,
    attempts: () => attempts,
    allow: () => {
      refuses = false
    }
  }
}
const round = async (world: FakeSandboxWorld, later = 0) => {
  await world.deps.services.runtime.clock.sleep(later)
  await world.manager.tend()
  await world.settled()
}
const saves = (world: FakeSandboxWorld) =>
  world.calls.filter((call) => call.path === "/v1/sandbox-archive").length
const machineStates = (world: FakeSandboxWorld) =>
  [...world.provider.machines.values()].map((machine) => machine.state)

const pause = async () => Promise.reject(new Error("no pausing today"))

describe("an archived sandbox that its provider won't delete", () => {
  it("pauses, saves its chats once and is deleted in the hour when the provider allows it", async () => {
    const { world, id, attempts, allow } = await refusingWorld()
    world.workspaces = archived

    await round(world)
    const kept = await world.deps.records.existing(id)
    expect(kept).toMatchObject({
      state: "ready",
      power: "paused",
      deletion: { state: "refused", hasSavedChats: true, hasSavedWork: true }
    })
    expect(kept.backupError).toMatch(/only its disk can cost money.*missing permission: delete/)
    for (let minutes = 0; minutes < 10; minutes += 2) await round(world, 2 * 60 * 1000)
    expect(attempts()).toBe(1)

    await round(world, HOUR)
    expect(attempts()).toBe(2)
    expect(machineStates(world)).toEqual(["stopped"])

    allow()
    await round(world, HOUR)
    const gone = await world.deps.records.existing(id)
    expect(gone).toMatchObject({ state: "archived", hasSavedChats: true, hasSavedWork: true })
    expect(gone.deletion).toBeUndefined()
    expect(gone.backupError).toBeUndefined()
    expect(world.provider.machines.size).toBe(0)
    expect(world.removed).toEqual(["sandbox-device"])
    expect(saves(world)).toBe(1)
  })

  it("is deleted at once when the provider's key is replaced", async () => {
    const { world, id, allow } = await refusingWorld()
    world.workspaces = archived
    await round(world)
    allow()
    const { accountId } = await world.deps.records.existing(id)

    await world.deps.catalog.updateAccount(accountId ?? "", {
      provider: "daytona",
      values: { apiKey: "dtn_may_delete" }
    })
    await world.settled()

    expect((await world.deps.records.existing(id)).state).toBe("archived")
    expect(saves(world)).toBe(1)
  })

  it("keeps the machine of a chat that somebody woke and brought back", async () => {
    const { world, id, allow } = await refusingWorld()
    world.workspaces = archived
    await round(world)
    allow()

    await world.manager.start(id)
    await world.settled()
    await round(world, 2 * 60 * 1000)
    expect(machineStates(world)).toEqual(["running"])
    world.workspaces = broughtBack
    await round(world, 2 * 60 * 1000)

    const wanted = await world.deps.records.existing(id)
    expect(wanted).toMatchObject({ state: "ready" })
    expect(wanted.deletion).toBeUndefined()
    expect(wanted.backupError).toBeUndefined()
    await round(world, 5 * 60 * 1000)
    expect(machineStates(world)).toEqual(["running"])
  })

  it("looks again before it deletes a machine that was woken and paused in between", async () => {
    const { world, id, allow } = await refusingWorld()
    world.workspaces = archived
    await round(world)
    allow()
    await world.manager.start(id)
    await world.settled()
    world.workspaces = broughtBack
    await world.manager.stop(id)
    await world.settled()

    await round(world, 2 * HOUR)
    await round(world, 2 * HOUR)

    expect(await world.deps.records.existing(id)).toMatchObject({ state: "ready", power: "paused" })
    expect(machineStates(world)).toEqual(["stopped"])
  })

  it("doesn't pause a chat that is brought back while the provider refuses", async () => {
    const { world, id } = await refusingWorld()
    world.workspaces = archived
    const { destroy } = world.provider
    Object.assign(world.provider, {
      destroy: async (machine: string) => {
        world.workspaces = broughtBack
        await destroy(machine)
      }
    })

    await round(world)

    const wanted = await world.deps.records.existing(id)
    expect(wanted.power).toBeUndefined()
    expect(wanted.deletion).toBeUndefined()
    expect(machineStates(world)).toEqual(["running"])
  })

  it.each(["can't pause at all", "fails to pause"])(
    "says that it still runs when the provider %s, and still checks the chat before deleting",
    async (why) => {
      const { world, id, attempts, allow } = await refusingWorld()
      world.workspaces = archived
      const { pausing } = world.provider
      Object.assign(world.provider, {
        pausing: why === "fails to pause" ? { ...pausing, pause } : undefined
      })

      await round(world)
      await round(world, 2 * 60 * 1000)
      const kept = await world.deps.records.existing(id)
      expect(kept.power).toBeUndefined()
      expect(kept.backupError).toMatch(/still runs and can cost money/)
      expect(attempts()).toBe(1)
      expect(saves(world)).toBe(1)

      allow()
      world.workspaces = broughtBack
      await round(world, HOUR)
      expect(machineStates(world)).toEqual(["running"])

      world.workspaces = archived
      await round(world)
      expect((await world.deps.records.existing(id)).state).toBe("archived")
    }
  )

  it.each([
    ["an agent works", { agents: [{ updatedAt: "2026-12-07T12:00:00.000Z", state: "working" }] }],
    ["a command runs", { runningCommands: 1 }]
  ])("waits with the delete while %s", async (_what, busy) => {
    const { world, id, attempts, allow } = await refusingWorld()
    world.workspaces = archived
    Object.assign(world.provider, { pausing: undefined })
    await round(world)
    allow()
    Object.assign(world, busy)

    await round(world, HOUR)
    expect(attempts()).toBe(1)

    Object.assign(world, { agents: [], runningCommands: 0 })
    await round(world)
    expect((await world.deps.records.existing(id)).state).toBe("archived")
  })

  it("saves again when something was said after the chats were saved", async () => {
    const { world, id, allow } = await refusingWorld()
    world.workspaces = archived
    Object.assign(world.provider, { pausing: undefined })
    await round(world)
    allow()
    await world.deps.services.runtime.clock.sleep(HOUR)
    const updatedAt = new Date(world.deps.services.runtime.clock.now()).toISOString()
    world.agents = [{ updatedAt, state: "idle" }]

    await round(world)
    await round(world)

    expect(saves(world)).toBe(2)
    expect((await world.deps.records.existing(id)).state).toBe("archived")
  })

  it("notices a machine that was deleted at the provider", async () => {
    const { world, id } = await refusingWorld()
    world.workspaces = archived
    await round(world)
    world.provider.machines.clear()

    await round(world)

    expect(await world.deps.records.existing(id)).toMatchObject({
      state: "archived",
      hasSavedChats: true
    })
  })

  it("deletes at once without saving again when somebody asks for it", async () => {
    const { world, id, allow } = await refusingWorld()
    world.workspaces = archived
    await round(world)
    allow()

    await world.manager.destroy(id)
    await world.settled()

    expect((await world.deps.records.existing(id)).state).toBe("archived")
    expect(saves(world)).toBe(1)
  })

  it.each([undefined, "paused"] as const)(
    "takes over a record from before, with power %s",
    async (power) => {
      const { world, id } = await refusingWorld()
      if (power) {
        await world.manager.stop(id)
        await world.settled()
      }
      await world.deps.records.put({
        ...(await world.deps.records.existing(id)),
        undeletedFor: "workspace",
        backupError: "Archived, but it couldn’t be deleted."
      })
      world.workspaces = archived

      await round(world)
      await round(world)

      const taken = await world.deps.records.existing(id)
      expect(taken).toMatchObject({ power: "paused", deletion: { state: "refused" } })
      expect(taken.undeletedFor).toBeUndefined()
    }
  )

  it("forgets the note of before once its chat is brought back", async () => {
    const { world, id } = await refusingWorld()
    await world.deps.records.put({
      ...(await world.deps.records.existing(id)),
      undeletedFor: "workspace",
      backupError: "Archived, but it couldn’t be deleted."
    })
    world.workspaces = broughtBack

    await round(world)

    expect((await world.deps.records.existing(id)).backupError).toBeUndefined()
  })
})

const withBackup = async (world: FakeSandboxWorld) => {
  world.workspaces = [{ id: "ws-1", isArchived: false }]
  await round(world)
  const before = saves(world)
  world.workspaces = []
  return before
}

describe("a sandbox whose chats the person has deleted too", () => {
  it("is deleted without saving anything, with the backup of before", async () => {
    const { world, id, allow } = await refusingWorld()
    const before = await withBackup(world)
    allow()

    await world.manager.destroy(id, { discardsChats: true })
    await world.settled()

    expect(saves(world)).toBe(before)
    expect(world.provider.machines.size).toBe(0)
    expect(await world.deps.records.get(id)).toBeUndefined()
    expect(await world.deps.services.store.archive(world.deps.userId, id)).toBeUndefined()
  })

  it("is deleted when the sandbox says so itself, but only for its own workspace", async () => {
    const { world, id, allow } = await refusingWorld()
    await withBackup(world)
    allow()
    const { deviceId = "" } = await world.deps.records.existing(id)

    await world.manager.workspaceDeleted(deviceId, "ws-other")
    await world.manager.workspaceDeleted("another-device", "ws-1")
    await world.settled()
    expect((await world.deps.records.existing(id)).state).toBe("ready")

    await world.manager.workspaceDeleted(deviceId, "WS-1")
    await world.manager.destroy(id, { discardsChats: true }).catch(() => undefined)
    await world.settled()
    expect(await world.deps.records.get(id)).toBeUndefined()
  })

  it("is paused when the provider refuses, and goes within the hour", async () => {
    const { world, id, attempts, allow } = await refusingWorld()
    const before = await withBackup(world)

    await world.manager.destroy(id, { discardsChats: true })
    await world.settled()
    const kept = await world.deps.records.existing(id)
    expect(kept).toMatchObject({ state: "ready", power: "paused", deletion: { asked: true } })
    expect(kept.error).toMatch(/destroying it failed: missing permission/)
    expect(kept.backupError).toMatch(/^Paused, so only its disk.*tries again every hour/)
    await round(world)
    expect(attempts()).toBe(1)

    allow()
    await round(world, HOUR)
    expect(saves(world)).toBe(before)
    expect(world.provider.machines.size).toBe(0)
    expect(await world.deps.records.get(id)).toBeUndefined()
  })
})

describe("a sandbox that somebody deleted while its provider refuses", () => {
  it("keeps its saved chats and goes within the hour", async () => {
    const { world, id, allow } = await refusingWorld()
    world.workspaces = broughtBack

    await world.manager.destroy(id)
    await world.settled()
    expect(machineStates(world)).toEqual(["stopped"])
    expect((await world.deps.records.existing(id)).backupError).toMatch(/every hour/)

    allow()
    await round(world, HOUR)
    expect(await world.deps.records.existing(id)).toMatchObject({
      state: "archived",
      hasSavedChats: true
    })
    expect(saves(world)).toBe(1)
  })

  it("is tried again although it still runs where nothing can be paused", async () => {
    const { world, id, allow } = await refusingWorld()
    world.workspaces = broughtBack
    Object.assign(world.provider, { pausing: undefined })

    await world.manager.destroy(id)
    await world.settled()
    expect((await world.deps.records.existing(id)).backupError).toMatch(/^It still runs/)

    allow()
    await round(world, HOUR)
    expect((await world.deps.records.existing(id)).state).toBe("archived")
  })
})
