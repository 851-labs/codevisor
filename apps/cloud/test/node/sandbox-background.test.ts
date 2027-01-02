import { describe, expect, it } from "vitest"

import { runnerActivityOf } from "../../src/sandboxes/sandbox-activity.ts"
import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

const minute = 60 * 1000

const leaving = (lastWorkedAt: unknown) => ({ backgroundWork: async () => ({ lastWorkedAt }) })
const refusing = { backgroundWork: () => Promise.reject(new Error("no answer")) }

const sandboxWithWork = async () => {
  const world = await fakeSandboxWorld()
  const sandbox = await readySandbox(world)
  const { clock } = world.deps.services.runtime
  world.workspaces = [{ id: "ws-1", isArchived: false }]
  world.runningCommands = 1
  const pass = async (minutes: number) => {
    await clock.sleep(minutes * minute)
    await world.manager.tend()
    return (await world.deps.records.existing(sandbox.id)).power
  }
  return { world, clock, pass }
}

describe("a sandbox with a background command", () => {
  it("stays awake while the command works, and pauses once it only waits", async () => {
    const { world, clock, pass } = await sandboxWithWork()
    world.lastWorkedAt = new Date(clock.now() + 30 * minute).toISOString()

    expect(await pass(45)).toBeUndefined()
    expect(await pass(16)).toBe("paused")
  })

  it("stays awake on a server that doesn't measure the work", async () => {
    const { pass } = await sandboxWithWork()

    expect(await pass(300)).toBeUndefined()
  })

  it.each([
    ["snapshot", [{ reason: "sandboxPause" }]],
    ["in-place", []]
  ] as const)(
    "tells the server of a %s sandbox of the pause only when that ends its commands",
    async (pauses, told) => {
      const world = await fakeSandboxWorld(pauses)
      const sandbox = await readySandbox(world)

      await world.manager.stop(sandbox.id)
      await world.settled()

      const drains = world.calls.filter(
        ({ method, path }) => method === "POST" && path === "/v1/restart/drain"
      )
      expect(drains.map(({ body }) => body)).toEqual(told)
    }
  )
})

describe("a sandbox with a cloud runner", () => {
  const now = Date.parse("2027-01-02T12:00:00.000Z")
  const chats = { live: false, lastActive: now - 60 * minute, lastChat: now - 60 * minute }
  const active = async (reach: Parameters<typeof runnerActivityOf>[0]) =>
    (await runnerActivityOf(reach, Promise.resolve(chats), { now, isDue: () => true })).lastActive

  it("counts from the work that the runner left on its disk", async () => {
    expect(await active(leaving(new Date(now - minute).toISOString()))).toBe(now - minute)
  })

  it("counts from its chats with an older runner, or one that doesn't answer", async () => {
    expect(await active({ backgroundWork: async () => undefined })).toBe(chats.lastActive)
    expect(await active(refusing)).toBe(chats.lastActive)
  })

  it("isn't asked while it wouldn't pause anyway", async () => {
    const context = { now, isDue: () => false }
    expect(await runnerActivityOf(refusing, Promise.resolve(chats), context)).toBe(chats)
  })

  it("doesn't believe a time that is still to come", async () => {
    expect(await active(leaving("2099-01-01T00:00:00.000Z"))).toBe(now)
  })
})
