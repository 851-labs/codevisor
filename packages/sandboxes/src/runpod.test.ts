import { afterEach, describe, expect, it, vi } from "vitest"

import { readProfileOptions } from "./options.js"
import { runpodAdapter } from "./runpod.js"

const credentials = { apiKey: "private-test-key" }
const provider = runpodAdapter.connect(credentials)
const spec = { name: "Test Pod", tags: { owner: "codevisor-cloud", machine: "attempt-1" } }
const gpu = {
  id: "NVIDIA GeForce RTX 4090",
  name: "RTX 4090",
  memory: 24,
  manufacturer: "NVIDIA",
  secure: true,
  price: { secure: 0.89 },
  maxCount: { secure: 4 },
  availability: "HIGH",
  dataCenters: [{ id: "US-KS-2", availability: "LOW" }]
}
const catalog = { gpus: [gpu, { ...gpu, id: "elsewhere", secure: false }] }
const running = { id: "pod", status: "RUNNING" }
const stopped = { ...running, status: "EXITED" }
const exec = { exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false }
const complete = { ...exec, stdout: "0 0\n" }
const machine = { providerMachineId: "pod" }
const denied = (status: number) => new Response("sensitive data", { status })

const exchange = (...responses: unknown[]) => {
  const requests: Request[] = []
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init))
    if (!responses.length) throw new Error("Unexpected Runpod request")
    const response = responses.shift()
    if (response instanceof Response) return response
    return Response.json(response)
  })
  return requests
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("Runpod", () => {
  it("verifies access and offers only Secure Cloud GPUs with their current list price and location", async () => {
    const requests = exchange({ pods: [] }, catalog, catalog)
    await runpodAdapter.verify?.(credentials)
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer private-test-key")
    expect(await runpodAdapter.accountChoices?.(credentials)).toEqual({
      gpu: [{ value: gpu.id, label: "RTX 4090 · 24 GB", hourlyRateUSD: 0.89 }],
      dataCenter: [
        { value: "any", label: "Any available" },
        { value: "US-KS-2", label: "US-KS-2" }
      ]
    })
  })
  it("refuses an unauthorized key without reflecting the response or key", async () => {
    exchange(denied(401))
    await expect(runpodAdapter.verify?.(credentials)).rejects.toThrow(
      /^Check your Runpod API key\.$/
    )
  })
  it("locates only the owner's live and paused Pods across pages after an interrupted create", async () => {
    const env = { CODEVISOR_OWNER: spec.tags.owner, CODEVISOR_MACHINE: spec.tags.machine }
    const requests = exchange(
      {
        pods: [running, { ...running, env: { ...env, CODEVISOR_OWNER: "other" } }],
        pagination: { hasNextPage: true, nextCursor: "a/b" }
      },
      {
        pods: [
          { ...stopped, env },
          { ...running, status: "TERMINATED", env }
        ]
      }
    )
    expect(await provider.list(spec.tags.owner)).toEqual([{ ...machine, tags: spec.tags }])
    expect(requests[1]?.url).toContain("cursor=a%2Fb")
  })
  it("rejects an unavailable GPU count or location without renting a different Pod", async () => {
    const requests = exchange(catalog, catalog)
    await expect(provider.create(spec, { gpuCount: 5 })).rejects.toThrow("up to 4")
    await expect(provider.create(spec, { dataCenter: "EU-1" })).rejects.toThrow("EU-1")
    expect(requests.map((r) => r.method)).toEqual(["GET", "GET"])
  })
  it("never schedules a stop when creating or waking a Pod", async () => {
    const options = { pauseAfter: "30" }
    expect(readProfileOptions(provider.definition, options)).not.toHaveProperty("pauseAfter")
    const requests = exchange(catalog, running, stopped, running, running, exec, complete, exec)
    const created = await provider.create(spec, options)
    expect(await requests[1]?.json()).not.toHaveProperty("stopAt")
    expect(created.expiresAt).toBeUndefined()
    expect(await provider.pausing?.wake(machine, spec, options)).toEqual(machine)
    expect(await requests[3]?.json()).toEqual({ action: "start" })
  })
  it("explains host GPU exhaustion on wake without disclosing the provider response", async () => {
    const detail = "There are not enough free GPUs on the host machine to start this pod."
    const requests = exchange(
      stopped,
      Response.json({ detail, hint: "sensitive" }, { status: 400 })
    )
    await expect(provider.pausing?.wake(machine, spec, {})).rejects.toThrow(
      /^No GPU is available on this Pod’s host\. Try again later\.$/
    )
    expect(requests).toHaveLength(2)
  })
  it("records a Pod before waiting for the terminal and reserves the requested persistent volume", async () => {
    vi.useFakeTimers()
    const options = readProfileOptions(provider.definition, {
      templateId: "gpu-dev",
      gpuCount: 2,
      volumeGB: 100,
      dataCenter: "US-KS-2"
    })
    const requests = exchange(catalog, running, running, denied(409), running, exec, complete, exec)
    const created = await provider.create(spec, options)
    expect(created).toMatchObject(machine)
    expect(requests[0]?.url).toContain("count=2")
    const body = await requests[1]?.json()
    expect(body).toMatchObject({
      name: spec.name,
      templateId: "gpu-dev",
      cloud: "SECURE",
      gpu: { id: gpu.id, count: 2 },
      dataCenterIds: ["US-KS-2"],
      ports: [],
      mounts: { persistent: { path: "/workspace", size: 100 } },
      env: { CODEVISOR_OWNER: spec.tags.owner, CODEVISOR_MACHINE: spec.tags.machine }
    })
    expect(body).not.toHaveProperty("image")
    expect(requests).toHaveLength(2)
    const ready = created.waitUntilReady?.()
    await vi.advanceTimersByTimeAsync(3000)
    await ready
    expect(requests.at(-1)?.url).toBe("https://api.runpod.io/v2/pods/pod/exec")
  })
  it("sends sensitive input outside argv and reassembles a command that outlives the exec request", async () => {
    const requests = exchange(exec, { ...exec, stdout: "7 6\nYQ==", stderr: "ZXJyb3IK" }, exec)
    const result = await provider.exec("pod", { script: "cat", stdin: "secret" })
    const sent = await requests[0]?.json()
    const encoded = Buffer.from("secret").toString("base64")
    expect(sent.command.join(" ")).not.toContain(encoded)
    expect(Object.values(sent.env)).toContain(encoded)
    expect(result).toEqual({ exitCode: 7, stdout: "a", stderr: "error\n" })
  })
  it("collects the same background command after a lost launch or polling response", async () => {
    const requests = exchange(denied(502), denied(503), complete, exec)
    expect(await provider.exec("pod", { script: "true" })).toMatchObject({ exitCode: 0 })
    const commands = await Promise.all(
      requests.map(async (request) => (await request.json()).command.join(" "))
    )
    expect(commands.filter((command) => command.includes("nohup"))).toHaveLength(1)
  })
  it("pauses manually and preserves a Runpod schedule when reconnecting to a running Pod", async () => {
    const scheduled = { ...running, stopAt: "2027-01-03T06:00:00Z" }
    const requests = exchange(running, stopped, scheduled, scheduled, exec, complete, exec)
    expect(await provider.pausing?.pause("pod")).toEqual(machine)
    expect(await requests[1]?.json()).toEqual({ action: "stop" })
    expect(await provider.pausing?.wake(machine, spec, {})).toEqual(machine)
    expect(requests.map((request) => request.method)).not.toContain("PATCH")
  })
  it("clears only the previous Codevisor stop and never adopts a Runpod schedule as a lease", async () => {
    const previous = "2027-01-03T06:00:00.000Z"
    const changed = { ...running, stopAt: "2027-01-03T08:00:00Z" }
    const requests = exchange(
      { ...running, stopAt: "2027-01-03T06:00:00Z" },
      running,
      changed,
      changed
    )
    await provider.pausing?.clearAutoStop?.("pod", previous)
    await provider.pausing?.clearAutoStop?.("pod", previous)
    expect(await provider.status("pod")).toEqual({ state: "running" })
    expect(requests.map((request) => request.method)).toEqual(["GET", "PATCH", "GET", "GET"])
    expect(await requests[1]?.json()).toEqual({ stopAt: null })
  })
  it("releases compute on a failed wake without deleting the workspace", async () => {
    const requests = exchange(stopped, running, running, denied(403), stopped)
    await expect(provider.pausing?.wake(machine, spec, {})).rejects.toThrow("Terminal")
    expect(await requests.at(-1)?.json()).toEqual({ action: "stop" })
  })
  it("keeps missing Pod cleanup idempotent", async () => {
    exchange(denied(404), denied(404), denied(403))
    expect(await provider.status("pod")).toEqual({ state: "gone" })
    await provider.destroy("pod")
    await expect(provider.destroy("pod")).rejects.toThrow("Pods read and write")
  })
})
