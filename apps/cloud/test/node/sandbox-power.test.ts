import { RUNPOD_DEFINITION, SandboxProviderError } from "@codevisor/sandboxes/core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

afterEach(() => vi.unstubAllGlobals())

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
