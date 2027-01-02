import { expect, it, vi } from "vitest"

import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

it.each(["for its agent", "for the sandbox to join"])(
  "deletes a sandbox at once that is cancelled while setup waits %s",
  async (what) => {
    const world = await fakeSandboxWorld()
    const { profileId = "", id: first } = await readySandbox(world)
    await world.manager.destroy(first)
    await world.settled()
    world.harnessAuth = Array.from({ length: 200 }, () => "unauthenticated")
    const { clock } = world.deps.services.runtime
    const redeemed = world.deps.account.redeemedDevices
    if (what === "for the sandbox to join")
      Object.assign(world.deps.account, { redeemedDevices: async () => new Map() })
    const started = clock.now()
    const waits = vi.spyOn(clock, "sleep")

    const { id } = await world.manager.create({
      profileId,
      projectId: "project",
      agent: { prompt: "Sort the fruit", title: "Sort the fruit", harness: "codex" }
    })
    waits.mockImplementationOnce(async () => {
      Object.assign(world.deps.account, { redeemedDevices: redeemed })
      await world.manager.destroy(id)
    })
    await world.settled()

    expect(await world.deps.records.get(id)).toBeUndefined()
    expect(world.provider.machines.size).toBe(0)
    expect(clock.now() - started).toBeLessThan(60_000)
  }
)
