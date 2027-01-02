import { describe, expect, it } from "vitest"

import { fakeSandboxWorld, readySandbox, type FakeSandboxWorld } from "./sandbox-test-support.ts"

const first = { id: "org/first", name: "First (Acme)" }
const second = { id: "org/second", name: "Second (Acme)" }

const keyOf = (world: FakeSandboxWorld, project: typeof first | undefined) => {
  const adapter = world.deps.services.adapter("daytona")
  if (adapter === undefined) throw new Error("Expected the provider")
  Object.assign(adapter, { projectOf: async () => project })
}
const replaceKey = async (world: FakeSandboxWorld, id: string) => {
  const { accountId = "" } = await world.deps.records.existing(id)
  return world.deps.catalog.updateAccount(accountId, {
    provider: "daytona",
    values: { apiKey: "dtn_other" }
  })
}
const round = async (world: FakeSandboxWorld) => {
  await world.manager.tend()
  await world.settled()
}

describe("the provider's project that a key is for", () => {
  it("refuses a key of another project while sandboxes of the old one stand, and names it", async () => {
    const world = await fakeSandboxWorld()
    keyOf(world, first)
    const { id } = await readySandbox(world)
    expect((await world.deps.records.existing(id)).madeIn).toBe(first.id)

    keyOf(world, second)
    await expect(replaceKey(world, id)).rejects.toThrow(/made in .*First \(Acme\).*for “Second/)
    await world.settled()
    expect(world.provider.machines.size).toBe(1)

    keyOf(world, first)
    await world.manager.destroy(id)
    await world.settled()
    keyOf(world, second)
    const saved = await replaceKey(world, id)
    expect(saved).not.toHaveProperty("project")
  })

  it("learns the project of a sandbox from before, and then believes that it is gone", async () => {
    const world = await fakeSandboxWorld()
    const { id } = await readySandbox(world)
    keyOf(world, first)
    await round(world)
    expect((await world.deps.records.existing(id)).madeIn).toBe(first.id)

    world.provider.machines.clear()
    world.presences.splice(0)
    await round(world)

    expect((await world.deps.records.existing(id)).error).toContain("no longer has this sandbox")
  })

  it("doesn't take a machine for deleted that the key may just not see", async () => {
    const world = await fakeSandboxWorld()
    const { id } = await readySandbox(world)
    await world.deps.records.put({
      ...(await world.deps.records.existing(id)),
      power: "paused",
      backupError: "Archived and paused.",
      deletion: {
        state: "refused",
        retryAt: 0,
        savedAt: 0,
        hasSavedChats: true,
        hasSavedWork: false
      }
    })
    const before = await world.deps.records.existing(id)
    keyOf(world, second)
    world.provider.machines.clear()

    await replaceKey(world, id)
    await world.settled()
    await round(world)

    const { deletion, ...kept } = await world.deps.records.existing(id)
    expect(kept).toEqual(
      Object.fromEntries(Object.entries(before).filter(([k]) => k !== "deletion"))
    )
    expect(deletion?.state).toBe("refused")
  })

  it("lets somebody remove what nobody can find, unless it is known to be elsewhere", async () => {
    const world = await fakeSandboxWorld()
    const { id } = await readySandbox(world)
    keyOf(world, second)
    world.provider.machines.clear()
    await world.deps.records.put({
      ...(await world.deps.records.existing(id)),
      power: "paused",
      madeIn: first.id
    })
    await world.manager.destroy(id)
    await world.settled()
    expect((await world.deps.records.existing(id)).state).toBe("ready")

    const { madeIn: _unknown, ...lost } = await world.deps.records.existing(id)
    await world.deps.records.put(lost)
    await world.manager.destroy(id)
    await world.settled()
    expect((await world.deps.records.existing(id)).state).toBe("archived")
  })
})
