import { once } from "node:events"
import { createServer } from "node:http"

import { DaytonaForbiddenError, DaytonaServiceUnavailableError } from "@daytona/sdk/v0"
import { FileSystemService, Sandbox } from "@daytona/sdk/v2"
import { onTestFinished, describe, expect, it, vi } from "vitest"

import { daytonaCloudClient } from "./daytona-cloud.js"
import type { DaytonaResources } from "./daytona-fields.js"
import type { DaytonaV0 } from "./daytona-v0.js"
import type { DaytonaSandboxInfo } from "./daytona.js"
import { DAYTONA_DEFAULT_API_URL, daytonaAdapter } from "./daytona.js"

const spec = { name: "box", tags: { owner: "device-a", machine: "m1" } }
const linux = { platform: "linux", cpu: 1, memoryGiB: 4, diskGiB: 5 }
const labels = { "codevisor-owner": "device-a", "codevisor-machine": "m1" }
const onV0 = "00000000-1234-4000-8000-000000000001"
const onV2 = "sbx_linux-us-east-ash-1"
const day = 24 * 60 * 60

interface Call {
  readonly route: string
  readonly key: string | undefined
  readonly body: unknown
}

interface Answer {
  readonly status: number
  readonly body: unknown
}

type Reply = (body: unknown) => Answer | undefined

const refused = (status: number, code: string, message: string): Answer => ({
  status,
  body: { code, message, source: "DAYTONA_API" }
})

const image = {
  id: "img_1",
  status: "ready",
  class: "linux",
  anonymous: true,
  name: null,
  error: null,
  created_at: "2026-12-31T00:00:00Z",
  updated_at: "2026-12-31T00:00:00Z",
  origin: "dockerfile",
  retention: "idle",
  format_version: 2,
  format_outdated: false,
  platform: false,
  default: false,
  deprecated: false
}

const inTurn = (...answers: ReadonlyArray<Answer>): Reply => {
  const left = [...answers]
  return () => left.shift()
}

const fakeV2 = async (replies: Readonly<Record<string, Reply>> = {}) => {
  const calls: Call[] = []
  const box = {
    id: onV2,
    toolbox_proxy_url: "http://127.0.0.1",
    class: "linux",
    name: "sandbox-1",
    status: "running",
    cpu: 0.5,
    cores_max: 0.5,
    memory_mib: 4096,
    disk_mib: 5120,
    port_map: [],
    region_id: "us-east-ash-1",
    persistent: true,
    labels
  }
  const mac = { ...box, id: "sbx_mac", class: "macos" }
  const become = (status: string) => {
    box.status = status
    return { id: box.id, status }
  }
  const routes: Readonly<Record<string, () => unknown>> = {
    "GET /api-keys/current": () => ({
      id: "key",
      name: "key",
      project_id: "project",
      created_at: "2026-12-31T00:00:00Z",
      project_permissions: ["write:sandboxes", "delete:sandboxes", "write:images"],
      context: { project_name: "default", org_id: "org-1", org_name: "Acme" }
    }),
    "GET /orgs/org-1/limits": () => ({
      sandbox_resources: { max_cores: 64, max_memory_mib: 32768, max_disk_mib: 524288 }
    }),
    "POST /images": () => image,
    "GET /images/img_1": () => image,
    "POST /sandboxes": () => become("running"),
    "GET /sandboxes/search": () => ({
      sandboxes: [box, mac],
      next_cursor: null,
      total: 2,
      total_relation: "eq"
    }),
    "GET /sandboxes/batch-wait": () => ({ sandboxes: [box] }),
    [`GET /sandboxes/${onV2}`]: () => box,
    [`POST /sandboxes/${onV2}/stop`]: () => become("stopped"),
    [`POST /sandboxes/${onV2}/start`]: () => become("running"),
    [`POST /sandboxes/${onV2}/resume`]: () => become("running"),
    [`PATCH /sandboxes/${onV2}/lifecycle-policy`]: () => ({
      id: box.id,
      lifecycle_policy: { wake_on_request: false, timeout_at: "2027-01-02T00:00:00Z" }
    })
  }
  const server = createServer(async (req, res) => {
    let data = ""
    for await (const part of req) data += part
    const { pathname } = new URL(req.url ?? "", "http://localhost")
    const route = `${req.method} ${pathname}`
    const key = req.headers["idempotency-key"]
    const body: unknown = data ? JSON.parse(data) : undefined
    calls.push({ route, key: typeof key === "string" ? key : undefined, body })
    const known = routes[route]
    const answer =
      replies[route]?.(body) ??
      (known ? { status: 200, body: known() } : refused(404, "NOT_FOUND", "not found"))
    res.writeHead(answer.status, { "content-type": "application/json" })
    res.end(JSON.stringify(answer.body))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing server address")
  vi.stubEnv("DAYTONA_V2_API_URL", `http://127.0.0.1:${address.port}`)
  onTestFinished(() => {
    vi.unstubAllEnvs()
    server.close()
  })
  const sent = (route: string) => calls.filter((call) => call.route === route)
  return { box, sent }
}

const fakeV0 = (
  snapshots: Readonly<Record<string, DaytonaResources>> = {},
  list: () => Promise<DaytonaSandboxInfo[]> = () =>
    Promise.resolve([{ id: onV0, state: "stopped", labels }])
) => {
  const calls: string[] = []
  const noted = (name: string) => (id: string) => {
    calls.push(`${name} ${id}`)
    return Promise.resolve()
  }
  const answered = (name: string) => (id: string) => {
    calls.push(`${name} ${id}`)
    return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" })
  }
  const v0: DaytonaV0 = {
    create: ({ source }) => {
      calls.push(`create ${source.kind}`)
      return Promise.resolve({ id: onV0, state: "started", labels })
    },
    upload: noted("upload"),
    run: answered("run"),
    runWindows: answered("windows"),
    info: (id) => {
      calls.push(`info ${id}`)
      return Promise.resolve({ id, state: "archived", labels })
    },
    start: noted("start"),
    stop: noted("stop"),
    archive: () => Promise.resolve(),
    remove: noted("remove"),
    list,
    snapshotSize: async (name) => {
      const size = snapshots[name]
      if (!size) throw new Error(`Snapshot ${name} not found`)
      return size
    },
    email: () => Promise.resolve(undefined)
  }
  return { v0, calls }
}

const denied = () => Promise.reject(new DaytonaForbiddenError("Forbidden", 403))
const down = () => Promise.reject(new DaytonaServiceUnavailableError("Down", 503))
const listedOn = async (v0: DaytonaV0) =>
  (await connect(v0).list("device-a")).map((machine) => machine.providerMachineId)

const account = { apiKey: "key", target: "us" }
const adapterOn = (v0: DaytonaV0, sleep = () => Promise.resolve()) =>
  daytonaAdapter((credentials) => daytonaCloudClient(credentials, v0, sleep))
const connect = (v0 = fakeV0().v0, sleep?: () => Promise<void>) =>
  adapterOn(v0, sleep).connect(account)

describe("Daytona Cloud", () => {
  it("creates Linux on v2 so that a time limit stops it and never deletes it", async () => {
    const { sent } = await fakeV2()

    const created = await connect().create(spec, linux)
    await created.waitUntilReady?.()

    expect(created).toMatchObject({ providerMachineId: onV2, platform: "linux" })
    expect(sent("POST /images").map((call) => call.body)).toEqual([
      { dockerfile: expect.stringContaining("curl ca-certificates git sudo") }
    ])
    expect(sent("POST /sandboxes")).toEqual([
      {
        route: "POST /sandboxes",
        key: expect.stringContaining("m1"),
        body: expect.objectContaining({
          image: "img_1",
          region_id: "us",
          labels,
          persistent: true,
          cpu: 0.5,
          cores_max: 0.5,
          memory_mib: 4096,
          memory_max_mib: 4096,
          disk_max_mib: 5120,
          lifecycle_policy: {
            on_timeout: "stop",
            timeout_seconds: day,
            idle_expiry_seconds: -1,
            wake_on_request: false
          }
        })
      }
    ])
    expect(sent("POST /sandboxes")[0]?.body).not.toHaveProperty("disk_mib")
  })

  it("waits while Daytona copies a new image to the sandbox's region", async () => {
    const copying = refused(
      409,
      "REGION_UNAVAILABLE",
      "region 'us' is unavailable: image 'img_1' is uploading from region 'eu'; retry in a few minutes"
    )
    const { sent } = await fakeV2({ "POST /sandboxes": inTurn(copying, copying) })
    const sleep = vi.fn(() => Promise.resolve())

    const created = await connect(undefined, sleep).create(spec, linux)

    expect(created.providerMachineId).toBe(onV2)
    expect(sent("POST /sandboxes")).toHaveLength(3)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it("stays within a shorter time limit that the organization sets", async () => {
    const tooLong = refused(
      400,
      "BAD_REQUEST",
      `bad request: timeout_seconds (${day}) exceeds the organization's maximum (7200)`
    )
    const { sent } = await fakeV2({ "POST /sandboxes": inTurn(tooLong) })

    await connect().create(spec, linux)

    const [first, second] = sent("POST /sandboxes")
    expect(second?.body).toMatchObject({
      lifecycle_policy: { timeout_seconds: 7200, on_timeout: "stop" }
    })
    expect(second?.key).not.toBe(first?.key)
  })

  it("reports why an image didn't build and creates nothing", async () => {
    const failed = { ...image, status: "failed", error: "apt-get: exit 100" }
    const { sent } = await fakeV2({
      "GET /images/img_1": () => ({ status: 200, body: failed })
    })

    await expect(connect().create(spec, linux)).rejects.toThrow("apt-get: exit 100")
    expect(sent("POST /sandboxes")).toEqual([])
  })

  it.each([
    { from: "stopped", route: "start" },
    { from: "paused", route: "resume" },
    { from: "running", route: undefined }
  ])("wakes a $from sandbox with a full time limit", async ({ from, route }) => {
    const { box, sent } = await fakeV2()
    box.status = from

    await connect().pausing?.wake({ providerMachineId: onV2 }, spec, linux)

    expect(sent(`PATCH /sandboxes/${onV2}/lifecycle-policy`)[0]?.body).toMatchObject({
      timeout_seconds: day,
      on_timeout: "stop"
    })
    const woken = ["start", "resume"].filter(
      (action) => sent(`POST /sandboxes/${onV2}/${action}`).length > 0
    )
    expect(woken).toEqual(route === undefined ? [] : [route])
    expect(box.status).toBe("running")
  })

  it("renews the full time limit while a sandbox works, and asks to be called again", async () => {
    const { sent } = await fakeV2()
    const provider = connect()

    const soon = await provider.pausing?.keepAlive?.(onV2, Date.parse("2027-01-01T01:00:00Z"))
    const late = await provider.pausing?.keepAlive?.(onV2, Date.parse("2027-01-03T00:00:00Z"))

    expect([soon, late]).toEqual(["2027-01-01T01:00:00.000Z", "2027-01-02T00:00:00.000Z"])
    expect(sent(`PATCH /sandboxes/${onV2}/lifecycle-policy`)[0]?.body).toMatchObject({
      timeout_seconds: day
    })
  })

  it("runs commands as root on v2, also when the image has another user and no sudo", async () => {
    await fakeV2()
    onTestFinished(() => {
      vi.restoreAllMocks()
    })
    vi.spyOn(FileSystemService.prototype, "writeText").mockResolvedValue()
    const exec = vi.spyOn(Sandbox.prototype, "exec").mockResolvedValue({
      processId: "proc",
      reason: "exited",
      exitCode: 3,
      stdout: "out",
      stderr: "err",
      output: "outerr",
      logs: []
    })

    const result = await connect().exec(onV2, { script: "true", stdin: "in", timeoutMs: 1500 })

    expect(result).toEqual({ exitCode: 3, stdout: "out", stderr: "err" })
    expect(exec.mock.calls[0]?.[1]).toMatchObject({ user: "root", executionTimeoutSeconds: 62 })
  })

  it("keeps running, pausing, waking and deleting older sandboxes on v0", async () => {
    await fakeV2()
    const { v0, calls } = fakeV0()
    const provider = connect(v0)

    const { state } = await provider.status(onV0)
    await provider.exec(onV0, { script: "true", stdin: "in" })
    await provider.pausing?.pause(onV0)
    await provider.pausing?.wake({ providerMachineId: onV0 }, spec, linux)
    const renewed = await provider.pausing?.keepAlive?.(onV0, Date.now())
    await provider.destroy(onV0)

    expect([state, renewed]).toEqual(["stopped", undefined])
    expect(calls).toEqual([
      `info ${onV0}`,
      `upload ${onV0}`,
      `run ${onV0}`,
      `stop ${onV0}`,
      `start ${onV0}`,
      `remove ${onV0}`
    ])
  })

  it("uses a snapshot from v0 while v2 doesn't have it yet, and says so", async () => {
    const missing = refused(404, "IMAGE_NOT_FOUND", "image 'team' not found")
    await fakeV2({ "POST /sandboxes": () => missing })
    const { v0, calls } = fakeV0({ team: { cpu: 2, memory: 4, disk: 10 } })
    const provider = connect(v0)

    const created = await provider.create(spec, { ...linux, snapshot: "team" })

    expect(created).toMatchObject({
      providerMachineId: onV0,
      notes: [expect.stringContaining("runs on v0")]
    })
    expect(calls).toEqual(["create v0-snapshot"])
    await expect(provider.create(spec, { ...linux, snapshot: "typo" })).rejects.toThrow(
      "no image named typo"
    )
  })

  it("lists sandboxes from both versions, and goes on without v0 once it refuses", async () => {
    await fakeV2()
    expect(await listedOn(fakeV0().v0)).toEqual([onV2, "macos:sbx_mac", onV0])
    expect(await listedOn(fakeV0({}, denied).v0)).toEqual([onV2, "macos:sbx_mac"])
    await expect(listedOn(fakeV0({}, down).v0)).rejects.toThrow("Down")
  })

  it("accepts a key that only v0 knows, and explains one that neither version accepts", async () => {
    const unknown = refused(401, "UNAUTHORIZED", "invalid api key")
    await fakeV2({ "GET /api-keys/current": () => unknown })

    expect(await adapterOn(fakeV0().v0).verify?.(account)).toEqual({})
    await expect(adapterOn(fakeV0({}, denied).v0).verify?.(account)).rejects.toThrow(
      "no access to Daytona v2"
    )
  })

  it("refuses a key that could rent a sandbox but never delete it", async () => {
    const key = {
      id: "key",
      name: "key",
      project_id: "project",
      created_at: "2026-12-31T00:00:00Z",
      project_permissions: ["write:sandboxes", "write:images"],
      context: { project_name: "default", org_id: "org-1", org_name: "Acme" }
    }
    await fakeV2({ "GET /api-keys/current": () => ({ status: 200, body: key }) })

    await expect(adapterOn(fakeV0().v0).verify?.(account)).rejects.toThrow("can’t delete sandboxes")
  })

  it("names the account by its organization and reads its Linux sizes from v2", async () => {
    await fakeV2()
    const windows = { regionId: "us", sandboxClass: "windows", maxCpuPerSandbox: 1 }
    const v2Fetch = globalThis.fetch
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const { url } = new Request(input, init)
      if (!url.startsWith(DAYTONA_DEFAULT_API_URL)) return v2Fetch(input, init)
      return Response.json({ organizationId: "org-1", regionUsage: [windows] })
    })
    onTestFinished(() => {
      vi.restoreAllMocks()
    })
    const adapter = adapterOn(fakeV0().v0)

    expect(await adapter.verify?.(account)).toEqual({ identity: "Acme" })
    expect(await adapter.projectOf?.(account)).toEqual({
      id: "org-1/project",
      name: "default (Acme)"
    })
    expect(await adapter.accountMaximums?.(account)).toEqual({
      cpu: 128,
      memoryGiB: 32,
      diskGiB: 512
    })
    expect(
      await adapter.connect(account).availability?.({
        platform: "win32",
        windowsSize: "windows-large"
      })
    ).toContain("smaller Windows size")
  })
})
