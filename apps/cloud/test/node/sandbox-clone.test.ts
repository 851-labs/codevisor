import type { ExecRequest } from "@codevisor/sandboxes/core"
import { describe, expect, it } from "vitest"

import { fakeSandboxWorld, readySandbox, type FakeSandboxWorld } from "./sandbox-test-support.ts"

const report = (channel: "stable" | "alpha", deviceId: string) => ({
  deviceId,
  name: deviceId,
  publicKey: `${deviceId}-key`,
  online: true,
  lastSeenAt: new Date(0).toISOString(),
  releaseChannel: channel
})

const setUpdateChannel = (world: FakeSandboxWorld, value: string) =>
  world.deps.environment.merge("settings", [
    { key: "updateChannel", value, timestamp: { wallMs: 1, counter: 0, deviceId: "mac-1" } }
  ])

const channelOf = async (world: FakeSandboxWorld, startedBy?: string) => {
  const { profileId } = await readySandbox(world)
  const created = await world.manager.create(
    { profileId: profileId!, projectId: "project-1" },
    startedBy
  )
  await world.settled()
  return created.releaseChannel
}

describe("the release channel of a new sandbox", { timeout: 30_000 }, () => {
  it("is that of the machine that starts it, over the account's setting", async () => {
    const world = await fakeSandboxWorld()
    world.presences.push(report("alpha", "studio"), report("stable", "laptop"))
    await setUpdateChannel(world, "stable")

    expect(await channelOf(world, "studio")).toBe("alpha")
  })

  it("is the account's setting when the starting machine has none", async () => {
    const world = await fakeSandboxWorld()
    world.presences.push(report("alpha", "studio"))
    await setUpdateChannel(world, "stable")

    expect(await channelOf(world, "mac-1")).toBe("stable")
  })

  it("is alpha when nobody set one and every machine of the account runs alpha", async () => {
    const world = await fakeSandboxWorld()
    world.presences.push(report("alpha", "studio"), {
      ...report("stable", "another-sandbox"),
      ephemeral: { provider: "e2b", ownerDeviceId: "codevisor-cloud" }
    })
    expect(await channelOf(world)).toBe("alpha")

    world.presences.push(report("stable", "laptop"))
    expect(await channelOf(world)).toBe("stable")
  })
})

it("waits for a clone that outlasts the provider's command limit, on a server that only answers at its end", async () => {
  const world = await fakeSandboxWorld()
  const exec = world.provider.exec
  const limits: Array<number | undefined> = []
  let looks = 0
  Object.assign(world.provider, {
    exec: (id: string, request: ExecRequest) => {
      if (!request.script.includes("codevisor-request-")) return exec(id, request)
      limits.push(request.timeoutMs)
      looks += 1
      const stdout = looks < 200 ? "running\n" : '0\n{"id":"remote-project"}'
      return Promise.resolve({ exitCode: 0, stdout, stderr: "" })
    }
  })

  const sandbox = await readySandbox(world)

  expect(sandbox).toMatchObject({ state: "ready", remoteProjectId: "remote-project" })
  expect(looks).toBe(200)
  expect(new Set(limits)).toEqual(new Set([60_000]))
  expect(world.calls.some(({ path }) => path === "/v1/projects/from-git/clone")).toBe(false)
}, 30_000)
