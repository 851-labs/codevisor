import { createHash } from "node:crypto"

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
const windows = { platform: "win32" }
const desktop = { id: "m_example", template: { id: "windows" }, state: "running" }
const windowsCatalog = {
  templates: [
    {
      id: "windows",
      latest: true,
      creatable: true,
      defaultSpec: { vcpus: 4, memMiB: 8192 },
      sizes: [{ vcpus: 8, memMiB: 16384 }]
    }
  ]
}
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

const execResponse = (exitCode = 0) =>
  new Response("event: exit\ndata: " + JSON.stringify({ exitCode, timedOut: false }) + "\n\n", {
    headers: { "Content-Type": "text/event-stream" }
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

  it("only offers Never on plans that allow always-on machines", async () => {
    const free = { ...paid, org: { name: "Personal" } }
    const { lifecycle, requests } = exchange(free, paid, free)
    const never = { value: "never", label: "Never" }
    const limited = await adapter.accountLimits?.(credentials)
    const unlimited = await adapter.accountLimits?.(credentials)
    expect(limited?.choices?.pauseAfter).not.toContainEqual(never)
    expect(unlimited?.choices?.pauseAfter).toContainEqual(never)
    expect(unlimited?.maximums).toEqual({ vcpus: 4, windowsVcpus: 4 })
    const raw = { pauseAfter: "never" }
    expect(() =>
      readProfileOptions(adapter.definition, raw, limited?.maximums, limited?.choices)
    ).toThrow("Pause when idle")
    expect(
      readProfileOptions(adapter.definition, raw, unlimited?.maximums, unlimited?.choices)
    ).toMatchObject(raw)
    await expect(lifecycle.create(spec, { pauseAfter: "never" })).rejects.toThrow("always-on")
    expect(requests.every((r) => r.method === "GET")).toBe(true)
  })

  it("boots the Windows desktop at its default size even after switching away from Linux", async () => {
    const { requests, lifecycle } = exchange(paid, windowsCatalog, done)
    const options = readProfileOptions(adapter.definition, { ...windows, vcpus: "32" })
    expect(options).toEqual({ ...windows, windowsVcpus: "4", pauseAfter: "30" })
    expect(await lifecycle.create(spec, options)).toEqual({ ...machine, ...windows })
    expect(await requests[2]!.json()).toEqual({
      templateId: "windows",
      vcpus: 4,
      memMiB: 8192,
      metadata,
      autoSuspendAfterSeconds: 0,
      vault: false
    })
  })

  it("checks both the live Windows catalog and plan before creating a machine", async () => {
    const { provider, lifecycle, requests } = exchange(
      { templates: [] },
      paid,
      windowsCatalog,
      paid,
      windowsCatalog
    )
    expect(await provider.availability?.(windows)).toContain("Windows is unavailable")
    await expect(lifecycle.create(spec, { ...windows, windowsVcpus: "16" })).rejects.toThrow(
      "template"
    )
    await expect(lifecycle.create(spec, { ...windows, windowsVcpus: "8" })).rejects.toThrow("plan")
    expect(requests.every((request) => request.method === "GET")).toBe(true)
  })

  it("verifies the snapshot OS in both directions and keeps the Windows snapshot size", async () => {
    const { requests, lifecycle } = exchange(linux, desktop, desktop, paid, done)
    const options = readProfileOptions(adapter.definition, {
      ...windows,
      windowsVcpus: "16",
      snapshot: "sn_windows"
    })
    await expect(lifecycle.create(spec, { ...windows, snapshot: "sn_linux" })).rejects.toThrow(
      "operating system"
    )
    await expect(lifecycle.create(spec, { snapshot: "sn_windows" })).rejects.toThrow(
      "operating system"
    )
    expect(await lifecycle.create(spec, options)).toEqual({ ...machine, ...windows })
    expect(await requests[4]!.json()).toEqual({
      snapshotId: "sn_windows",
      metadata,
      autoSuspendAfterSeconds: 0,
      vault: false
    })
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

  it("sends Windows scripts and Unicode input privately without cmd.exe quoting or length limits", async () => {
    const { requests, provider } = exchange(desktop, execResponse(19))
    const script = "Write-Output 'Ada & David'\n".repeat(900)
    const stdin = "private-token 👩🏽‍💻\n"
    const result = await provider.exec("m_example", { shell: "powershell", script, stdin })
    expect(result.exitCode).toBe(19)
    const body = await requests[1]!.json()
    expect(body.noHistory).toBe(true)
    expect(body.cmd).toMatch(/^powershell\.exe /)
    expect(body.cmd).not.toContain("private-token")
    expect(body.cmd.length).toBeLessThan(8192)
    expect(JSON.parse(Buffer.from(body.stdin, "base64").toString())).toEqual({ script, stdin })
  })

  it("uses a verified file for large Windows inputs and cleans it up when the command fails", async () => {
    const stdin = "x".repeat(150000)
    const script = "save"
    const payload = Buffer.from(JSON.stringify({ script, stdin })).toString("base64")
    const uploaded = {
      size: payload.length,
      sha256: createHash("sha256").update(payload).digest("hex")
    }
    const { requests, provider } = exchange(desktop, uploaded, execResponse(3), { exitCode: 0 })
    const result = await provider.exec("m_example", { shell: "powershell", script, stdin })
    expect(result.exitCode).toBe(3)
    const staging = new URL(requests[1]!.url).searchParams.get("path")
    expect(requests[1]!.method).toBe("PUT")
    expect(staging).toMatch(/^\/tmp\/codevisor-/)
    expect(await requests[1]!.text()).toBe(payload)
    const run = await requests[2]!.json()
    expect(run.noHistory).toBe(true)
    expect(run.stdin).toBeUndefined()
    expect((await requests[3]!.json()).cmd).toContain(staging)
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
