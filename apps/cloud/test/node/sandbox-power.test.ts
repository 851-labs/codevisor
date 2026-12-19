import { afterEach, describe, expect, it, vi } from "vitest"

import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

afterEach(() => vi.unstubAllGlobals())

describe("cloud sandbox power management", { timeout: 30_000 }, () => {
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

  it("renews a lease during GPU work and counts idle time from the last GPU activity", async () => {
    const world = await fakeSandboxWorld()
    const sandbox = await readySandbox(world)
    const busy = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)
    Object.assign(world.provider.pausing ?? {}, { busy })
    const { clock } = world.deps.services.runtime

    await clock.sleep(31 * 60_000)
    await world.manager.tend()
    expect(world.provider.keptAlive.at(-1)?.untilMs).toBeGreaterThan(clock.now())
    await clock.sleep(29 * 60_000)
    await world.manager.tend()
    expect((await world.deps.records.existing(sandbox.id)).power).toBeUndefined()

    await clock.sleep(60_000)
    await world.manager.tend()
    expect((await world.deps.records.existing(sandbox.id)).power).toBe("paused")
  })
})
