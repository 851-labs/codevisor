import { RUNPOD_DEFINITION, SandboxProviderError } from "@codevisor/sandboxes/core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { stopSandbox } from "../../src/sandboxes/power.ts"
import { fakeSandboxWorld, readySandbox, type FakeSandboxWorld } from "./sandbox-test-support.ts"

afterEach(() => vi.unstubAllGlobals())

const stoppedUnlessRunning = (
  status: Awaited<ReturnType<FakeSandboxWorld["provider"]["status"]>>
) => (status.state === "running" ? status : { state: "stopped" })

const drainCalls = (world: FakeSandboxWorld) => () =>
  world.calls.filter(({ path }) => path === "/v1/restart/drain").map(({ method }) => method)

describe("cloud sandbox power management", { timeout: 30_000 }, () => {
  it("destroys a sandbox whose profile was deleted", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    await world.deps.catalog.removeProfile(sandbox.profileId ?? "")

    await world.manager.tend()
    await world.manager.destroy(sandbox.id)
    await world.settled()

    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({ state: "archived" })
    expect(world.provider.machines.size).toBe(0)
  })

  it("keeps the snapshot of a sandbox that is paused while an earlier one is checked", async () => {
    const world = await fakeSandboxWorld("snapshot")
    const sandboxes = [await readySandbox(world), await readySandbox(world)]
    const status = world.provider.status
    let pausedId: string | undefined
    Object.assign(world.provider, {
      status: async (id: string) => {
        if (pausedId === undefined) {
          pausedId = sandboxes.find((sandbox) => sandbox.providerMachineId !== id)!.id
          await world.manager.stop(pausedId)
          await world.settled()
        }
        return stoppedUnlessRunning(await status(id))
      }
    })

    await world.manager.tend()
    await world.settled()

    const paused = await world.deps.records.existing(pausedId!)
    expect(paused.power).toBe("paused")
    expect([...world.provider.snapshots]).toEqual([paused.pausedSnapshot])
    await world.manager.start(paused.id)
    await world.settled()
    expect((await world.deps.records.existing(paused.id)).power).toBeUndefined()
  })

  it("keeps the snapshot when another process pauses the sandbox being checked", async () => {
    const world = await fakeSandboxWorld("snapshot")
    const sandbox = await readySandbox(world)
    const status = world.provider.status
    Object.assign(world.provider, {
      status: async (id: string) => {
        if (world.provider.snapshots.size === 0) await stopSandbox(world.deps, sandbox)
        return stoppedUnlessRunning(await status(id))
      }
    })

    await world.manager.tend()

    const paused = await world.deps.records.existing(sandbox.id)
    expect(paused.power).toBe("paused")
    expect([...world.provider.snapshots]).toEqual([paused.pausedSnapshot])
  })

  it("pauses the chats before a provider stops their processes, and not otherwise", async () => {
    const stopping = await fakeSandboxWorld("snapshot")
    const sandbox = await readySandbox(stopping)
    const calls = drainCalls(stopping)
    const { pause } = stopping.provider.pausing!
    let callsAtPause: ReadonlyArray<string> = []
    Object.assign(stopping.provider.pausing!, {
      pause: (id: string) => {
        callsAtPause = calls()
        return pause(id)
      }
    })
    await stopping.manager.stop(sandbox.id)
    await stopping.settled()
    expect(callsAtPause).toEqual(["POST", "GET"])
    expect(calls()).toEqual(callsAtPause)

    const freezing = await fakeSandboxWorld("in-place")
    await freezing.manager.stop((await readySandbox(freezing)).id)
    await freezing.settled()
    expect(drainCalls(freezing)()).toEqual([])
  })

  it("deletes a stopped sandbox whose snapshot is missing", async () => {
    const world = await fakeSandboxWorld("snapshot")
    const sandbox = await readySandbox(world)
    const status = world.provider.status
    Object.assign(world.provider, {
      status: async (id: string) => stoppedUnlessRunning(await status(id))
    })
    await world.manager.stop(sandbox.id)
    await world.settled()
    const { pausedSnapshot: _lost, ...broken } = await world.deps.records.existing(sandbox.id)
    await world.deps.records.put(broken)

    const { wake } = world.provider.pausing!
    Object.assign(world.provider.pausing!, {
      wake: (...[paused, ...rest]: Parameters<typeof wake>) =>
        paused.snapshot === undefined
          ? Promise.reject(new Error("no snapshot to wake from"))
          : wake(paused, ...rest)
    })

    await world.manager.destroy(sandbox.id)
    await world.settled()

    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
      state: "archived",
      hasSavedChats: false
    })
  })

  it("lets the chats continue when the provider refuses to pause", async () => {
    const world = await fakeSandboxWorld("snapshot")
    const sandbox = await readySandbox(world)
    Object.assign(world.provider.pausing!, {
      pause: () => Promise.reject(new Error("no room for a snapshot"))
    })

    await world.manager.stop(sandbox.id)
    await world.settled()

    expect(drainCalls(world)()).toEqual(["POST", "GET", "DELETE"])
    expect((await world.deps.records.existing(sandbox.id)).power).toBeUndefined()
  })

  it("retires a previous Runpod stop once and ignores a saved 30-minute timeout", async () => {
    const world = await fakeSandboxWorld("in-place", { id: "runpod" })
    const sandbox = await readySandbox(world)
    const { clock } = world.deps.services.runtime
    const { records } = world.deps
    const expiresAt = new Date(clock.now() + 3_600_000).toISOString()
    await records.put({ ...sandbox, expiresAt })
    const clearAutoStop = vi.fn(() => Promise.resolve())
    const { pause, wake } = world.provider.pausing!
    Object.assign(world.provider, {
      definition: RUNPOD_DEFINITION,
      pausing: { pause, wake, clearAutoStop }
    })

    const [profile] = await world.deps.catalog.profiles()
    expect(profile?.values).not.toHaveProperty("pauseAfter")
    await world.manager.tend()
    expect((await records.existing(sandbox.id)).expiresAt).toBeUndefined()
    await clock.sleep(6 * 3_600_000)
    await world.manager.tend()
    expect(clearAutoStop.mock.calls).toEqual([[sandbox.providerMachineId, expiresAt]])
    expect((await records.existing(sandbox.id)).power).toBeUndefined()
  })

  it("refuses to pause a sandbox whose provider wipes its disk", async () => {
    const world = await fakeSandboxWorld("in-place", { id: "runpod" })
    const sandbox = await readySandbox(world)
    const pausing = world.provider.pausing!
    const pause = vi.spyOn(pausing, "pause")
    Object.assign(world.provider, { pausing: { ...pausing, refusal: "It can't be paused." } })

    await expect(world.manager.stop(sandbox.id)).rejects.toMatchObject({
      status: 409,
      message: "It can't be paused."
    })
    await world.settled()
    expect(pause).not.toHaveBeenCalled()
    expect((await world.deps.records.existing(sandbox.id)).power).toBeUndefined()
  })

  it("reports a refused wake on the paused sandbox and clears the reason on retry", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    await world.manager.stop(sandbox.id)
    await world.settled()
    const reason = "No GPU is available on this Pod’s host. Try again later."
    vi.spyOn(world.provider.pausing!, "wake").mockRejectedValueOnce(
      new SandboxProviderError("runpod", reason)
    )
    await world.manager.start(sandbox.id)
    await world.settled()
    expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
      power: "paused",
      error: reason,
      providerMachineId: sandbox.providerMachineId
    })
    expect((await world.manager.start(sandbox.id)).error).toBeUndefined()
    await world.settled()
    const awake = await world.deps.records.existing(sandbox.id)
    expect(awake.power).toBeUndefined()
    expect(awake.error).toBeUndefined()
  })

  it("installs Alpha on the ephemeral disk and reinstalls from the same channel on wake", async () => {
    const world = await fakeSandboxWorld()
    Object.assign(world.provider, { ephemeralInstallDir: "/opt/codevisor/server" })
    await world.deps.environment.merge("settings", [
      {
        key: "updateChannel",
        value: "alpha",
        timestamp: { wallMs: 1, counter: 0, deviceId: "mac" }
      }
    ])
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ version: "0.1.121-alpha.3139" }))
        .mockResolvedValueOnce(Response.json({ version: "0.1.121-alpha.3140" }))
    )
    const sandbox = await readySandbox(world)
    const install = world.provider.execs[0]?.request.script
    expect(install).toContain("CODEVISOR_VERSION='0.1.121-alpha.3139'")
    expect(install).toContain("CODEVISOR_INSTALL_DIR='/opt/codevisor/server'")
    await world.manager.stop(sandbox.id)
    await world.settled()
    const restart = vi.spyOn(world.provider, "exec")
    await world.manager.start(sandbox.id)
    await world.settled()
    const script = restart.mock.calls[0]?.[1].script
    expect(script).toContain("CODEVISOR_VERSION='0.1.121-alpha.3140'")
    expect(script).toContain("CODEVISOR_INSTALL_DIR='/opt/codevisor/server'")
  })

  it("returns compute to the provider when restoring the server on a new disk fails", async () => {
    const world = await fakeSandboxWorld()
    Object.assign(world.provider, { ephemeralInstallDir: "/opt/codevisor/server" })
    const sandbox = await readySandbox(world)
    await world.manager.stop(sandbox.id)
    await world.settled()
    const restart = vi.spyOn(world.provider, "exec").mockResolvedValueOnce({
      exitCode: 1,
      stdout: "",
      stderr: "download failed"
    })

    await world.manager.start(sandbox.id)
    await world.settled()

    const request = restart.mock.calls[0]?.[1]
    expect(request?.script).toContain("CODEVISOR_INSTALL_DIR='/opt/codevisor/server'")
    expect(request?.script).not.toContain("auth login")
    expect((await world.deps.records.existing(sandbox.id)).power).toBe("paused")
    expect(world.provider.machines.get(sandbox.providerMachineId ?? "")?.state).toBe("stopped")

    await world.manager.start(sandbox.id)
    await world.settled()
    expect((await world.deps.records.existing(sandbox.id)).power).toBeUndefined()
  })
})
