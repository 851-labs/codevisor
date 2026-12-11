import { describe, expect, it } from "vitest"

import { makeFakeSandboxProvider } from "./fake-provider.js"
import { sandboxLifecycle, serveLifecycleCall, type LifecycleCall } from "./lifecycle.js"
import { SandboxProviderError } from "./provider.js"

const spec = { name: "box", tags: { owner: "codevisor-cloud", machine: "sandbox-1" } }

const roundTrip = async (calls: (call: LifecycleCall) => Promise<unknown>, call: LifecycleCall) =>
  JSON.parse(JSON.stringify(await calls(call))) as unknown

describe("the sandbox lifecycle every provider implements", () => {
  it("creates, stops, starts, reports and destroys a sandbox that pauses in place", async () => {
    const provider = makeFakeSandboxProvider({ pauses: "in-place" })
    const lifecycle = sandboxLifecycle(provider)

    const created = await lifecycle.create(spec, {})
    const stopped = await lifecycle.stop(created.providerMachineId)
    expect(await lifecycle.status(created.providerMachineId)).toEqual({ state: "stopped" })
    const started = await lifecycle.start(stopped, spec, {})
    expect(started.providerMachineId).toBe(created.providerMachineId)
    expect(await lifecycle.status(created.providerMachineId)).toEqual({ state: "running" })
    await lifecycle.destroy(created.providerMachineId)
    expect(await lifecycle.status(created.providerMachineId)).toEqual({ state: "gone" })
  })

  it("starts a snapshotted sandbox as a new one, as Modal does", async () => {
    const lifecycle = sandboxLifecycle(makeFakeSandboxProvider({ pauses: "snapshot" }))
    const created = await lifecycle.create(spec, {})

    const stopped = await lifecycle.stop(created.providerMachineId)
    const started = await lifecycle.start(stopped, spec, {})

    expect(stopped.snapshot).toBeDefined()
    expect(started.providerMachineId).not.toBe(created.providerMachineId)
  })

  it("resumes a provider that can't pause, and refuses to stop it", async () => {
    const provider = makeFakeSandboxProvider({ resumable: true })
    const lifecycle = sandboxLifecycle(provider)
    const created = await lifecycle.create(spec, {})

    await expect(lifecycle.stop(created.providerMachineId)).rejects.toThrow(SandboxProviderError)
    await expect(
      lifecycle.start({ providerMachineId: created.providerMachineId }, spec, {})
    ).resolves.toEqual({
      providerMachineId: created.providerMachineId
    })
    await expect(
      sandboxLifecycle(makeFakeSandboxProvider()).start({ providerMachineId: "x" }, spec, {})
    ).rejects.toThrow("can't start")
  })

  it("serves every call as plain data, so a Mac can answer it over its connection", async () => {
    const provider = makeFakeSandboxProvider({
      pauses: "in-place",
      onExec: () => ({ exitCode: 0, stdout: "hi", stderr: "" })
    })
    const calls = (call: LifecycleCall) => serveLifecycleCall(sandboxLifecycle(provider), call)

    const created = await roundTrip(calls, { method: "create", spec, options: {} })
    expect(created).toMatchObject({ providerMachineId: "fake-1", platform: "linux" })
    expect(
      await roundTrip(calls, {
        method: "exec",
        providerMachineId: "fake-1",
        request: { script: "echo hi" }
      })
    ).toEqual({ exitCode: 0, stdout: "hi", stderr: "" })
    const stopped = await roundTrip(calls, { method: "stop", providerMachineId: "fake-1" })
    expect(stopped).toEqual({ providerMachineId: "fake-1" })
    expect(await roundTrip(calls, { method: "status", providerMachineId: "fake-1" })).toEqual({
      state: "stopped"
    })
    expect(
      await roundTrip(calls, {
        method: "start",
        stopped: { providerMachineId: "fake-1" },
        spec,
        options: {}
      })
    ).toEqual({ providerMachineId: "fake-1" })
    expect(await roundTrip(calls, { method: "destroy", providerMachineId: "fake-1" })).toBeNull()
    expect(provider.machines.size).toBe(0)
  })
})
