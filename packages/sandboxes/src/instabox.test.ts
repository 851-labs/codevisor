import { afterEach, describe, expect, it, vi } from "vitest"

import { instaboxClient } from "./instabox-api.js"
import { instaboxAdapter } from "./instabox.js"
import { sandboxLifecycle } from "./lifecycle.js"
import { readProfileOptions } from "./options.js"

const adapter = instaboxAdapter(instaboxClient)
const credentials = { apiKey: "test-key" }
const spec = { name: "My Sandbox", tags: { owner: "codevisor-cloud", machine: "box-id" } }
const metadata = { "codevisor-owner": "codevisor-cloud", "codevisor-machine": "box-id" }
const mac = { platform: "darwin" }
const machine = { providerMachineId: "m_example" }
const done = { id: "op_example", machineId: "m_example", state: "succeeded" }
const stopped = { template: { id: "macos" }, state: "stopped" }
const linux = { template: { id: "agent-browser" }, state: "running" }
const paid = {
  org: { name: "Team", alwaysOnAllowed: true },
  allowedSpecs: [{ vcpus: 4, memMiB: 8192 }]
}
const prices = (minimumUSD = 12) => ({
  templates: [{ id: "macos", latest: true, minimumLease: { hours: 24, hourUSD: 0.5, minimumUSD } }]
})

const exchange = (...replies: ReadonlyArray<unknown>) => {
  const requests: Request[] = []
  const responses = [...replies]
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init))
    const next = responses.shift()
    if (next === undefined) throw new Error("Unexpected InstaBox request")
    return next instanceof Response ? next : Response.json(next)
  })
  const provider = adapter.connect(credentials)
  return { provider, lifecycle: sandboxLifecycle(provider), requests }
}

afterEach(() => vi.unstubAllGlobals())

describe("InstaBox", () => {
  it("keeps the key in the cloud, identifies the workspace and only lists tagged machines", async () => {
    const boxes = [
      { id: "m_example", metadata, spec: {} },
      { id: "m_extra", metadata: { "codevisor-owner": "codevisor-cloud" }, spec: {} }
    ]
    const { requests, provider } = exchange(paid, { machines: [] }, { machines: boxes })
    expect(await adapter.verify?.(credentials)).toEqual({ identity: "Team" })
    expect(await provider.list("codevisor-cloud")).toEqual([{ ...machine, tags: spec.tags }])
    expect(new URL(requests[2]!.url).searchParams.get("metadata")).toBe(
      "codevisor-owner:codevisor-cloud"
    )
  })

  it("creates a Linux machine at the requested paired size and follows the boot operation", async () => {
    const { requests, lifecycle } = exchange(paid, { ...done, state: "queued" }, done)
    const options = readProfileOptions(adapter.definition, {})
    expect(await lifecycle.create(spec, options)).toEqual({ ...machine, platform: "linux" })
    expect(await requests[1]!.json()).toEqual({
      templateId: "agent-browser",
      vcpus: 4,
      memMiB: 8192,
      metadata,
      vault: false,
      autoSuspendAfterSeconds: 0
    })
    expect(requests[1]!.headers.get("Idempotency-Key")).toBeTruthy()
    expect(requests[2]!.url).toContain("/operations/op_example?wait=")
  })

  it("uses a snapshot's size and keeps the free plan's fixed idle timeout", async () => {
    const { requests, lifecycle } = exchange(linux, { ...paid, org: { name: "Personal" } }, done)
    await lifecycle.create(spec, { snapshot: "sn_linux" })
    expect(await requests[2]!.json()).toEqual({ snapshotId: "sn_linux", metadata, vault: false })
  })

  it("saves a Mac profile with just the operating system and drops Linux sizing", () => {
    const values = readProfileOptions(adapter.definition, { ...mac, vcpus: "4" })
    expect(values).toEqual({ platform: "darwin", pauseAfter: "30" })
  })

  it("refuses higher Mac pricing even on wake", async () => {
    const { requests, lifecycle } = exchange(prices(18), stopped, prices(18))
    await expect(lifecycle.create(spec, mac)).rejects.toThrow("pricing")
    await expect(lifecycle.start(machine, spec, mac)).rejects.toThrow("pricing")
    expect(requests.map((r) => r.method)).toEqual(["GET", "GET", "GET"])
  })

  it("cannot start a Mac through a Linux snapshot profile", async () => {
    const { lifecycle, requests } = exchange(stopped)
    await expect(lifecycle.create(spec, { snapshot: "sn_mac" })).rejects.toThrow("operating system")
    expect(requests).toHaveLength(1)
  })

  it("never starts a new Mac lease when the profile has changed to Linux", async () => {
    const { requests, lifecycle } = exchange(stopped)
    await expect(lifecycle.start(machine, spec, { platform: "linux" })).rejects.toThrow("macOS")
    expect(requests.map((request) => request.method)).toEqual(["GET"])
  })

  it("accepts Mac leases on create and wake and never accepts another lease to archive it", async () => {
    const needsLease = Response.json(
      { error: { code: "minimum_lease_required", message: "accept" } },
      { status: 400 }
    )
    const { requests, lifecycle } = exchange(
      prices(),
      done,
      { ...stopped, state: "running" },
      done,
      stopped,
      prices(),
      done,
      stopped,
      needsLease,
      done,
      new Response(null, { status: 404 })
    )
    expect(await lifecycle.create(spec, mac)).toEqual({ ...machine, platform: "darwin" })
    expect(await requests[1]!.json()).toEqual({
      templateId: "macos",
      acceptMinimumLease: true,
      metadata,
      vault: false
    })
    await lifecycle.stop(machine.providerMachineId)
    expect(requests[3]!.url).toMatch(/\/stop$/)
    expect(await requests[3]!.json()).toEqual({ now: true })
    await lifecycle.start(machine, spec, mac)
    expect(await requests[6]!.json()).toEqual({ acceptMinimumLease: true })
    await expect(lifecycle.start(machine, spec, mac, "cleanup")).rejects.toThrow("Wake this Mac")
    expect(await requests[8]!.json()).toEqual({})
    await lifecycle.destroy(machine.providerMachineId)
    expect(requests[9]!.headers.get("X-Confirm-Delete")).toBe("m_example")
    expect(requests[9]!.url).toMatch(/m_example\?now=true$/)
    expect(await lifecycle.status(machine.providerMachineId)).toEqual({ state: "gone" })
  })

  it("suspends Linux in place and checks status without waking it", async () => {
    const { requests, lifecycle } = exchange(linux, done, { ...linux, state: "suspended" })
    await lifecycle.stop(machine.providerMachineId)
    expect(requests[1]!.url).toMatch(/\/suspend$/)
    expect(await lifecycle.status(machine.providerMachineId)).toEqual({ state: "stopped" })
  })

  it("streams output, preserves nonzero exits and sends the invite on stdin within the exec limit", async () => {
    const events =
      'event: stderr\ndata: {"data":"failed"}\n\nevent: exit\ndata: {"exitCode":7,"timedOut":false}\n\n'
    const { requests, provider } = exchange(
      linux,
      new Response(events, { headers: { "Content-Type": "text/event-stream" } })
    )
    const output = vi.fn()
    const result = await provider.exec("m_example", {
      script: "read code",
      stdin: "invite\n",
      timeoutMs: 900000,
      onOutput: output
    })
    expect(result).toEqual({ exitCode: 7, stdout: "", stderr: "failed" })
    expect(output).toHaveBeenCalledWith("stderr", "failed")
    expect(await requests[1]!.json()).toMatchObject({
      cmd: "read code",
      stdin: "invite\n",
      timeoutSeconds: 600
    })
  })
})
