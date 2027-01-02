import { describe, expect, it } from "vitest"

import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

describe("a sandbox that its provider won't delete", () => {
  it("says that an archived sandbox still costs money while the provider refuses to delete it", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    const destroy = world.provider.destroy
    Object.assign(world.provider, {
      destroy: async () => Promise.reject(new Error("missing permission: delete"))
    })
    world.workspaces = [{ id: "ws-1", isArchived: true }]

    await world.manager.tend()
    await world.settled()

    const undeleted = await world.deps.records.existing(sandbox.id)
    expect(undeleted).toMatchObject({ state: "ready", undeletedFor: "workspace" })
    expect(undeleted.backupError).toMatch(/can still cost money.*missing permission: delete/)
    expect(world.provider.machines.size).toBe(1)

    Object.assign(world.provider, { destroy })
    await world.manager.tend()
    await world.settled()

    const archived = await world.deps.records.existing(sandbox.id)
    expect(archived.state).toBe("archived")
    expect(archived.backupError).toBeUndefined()
    expect(world.provider.machines.size).toBe(0)
  })

  it("stops saying that a sandbox should be gone once its chat is brought back", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    await world.deps.records.put({
      ...sandbox,
      undeletedFor: "workspace",
      backupError: "Archived, but it couldn’t be deleted."
    })
    world.workspaces = [{ id: "ws-1", isArchived: false }]

    await world.manager.tend()
    await world.settled()

    expect((await world.deps.records.existing(sandbox.id)).backupError).toBeUndefined()
  })
})
