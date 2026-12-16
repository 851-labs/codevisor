import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { stat, writeFile, rm } from "node:fs/promises"
import { createServer } from "node:http"

import { FileSystemService, Sandbox } from "@daytona/sdk/v2"
import { afterEach, describe, expect, it, vi } from "vitest"

import { daytonaSdkClient } from "./daytona-sdk.js"
import { DAYTONA_DEFINITION, daytonaAdapter } from "./daytona.js"
import { readProfileOptions } from "./options.js"

const spec = { name: "build", tags: { owner: "device-a", machine: "m1" } }
const mac = { platform: "darwin" }
const labels = { "codevisor-owner": "device-a", "codevisor-machine": "m1" }
const region = "us-east-bos-1"
const account = { apiKey: "test", target: region }
const connect = () => daytonaAdapter(daytonaSdkClient).connect(account)

interface Call {
  readonly method: string
  readonly path: string
  readonly key?: string
  readonly body?: unknown
}

const macApi = async () => {
  const calls: Call[] = []
  const box = {
    id: "sbx_mac",
    toolbox_proxy_url: "http://127.0.0.1",
    class: "macos",
    name: "build",
    status: "running",
    cpu: 4,
    cores_max: 4,
    memory_mib: 8192,
    disk_mib: 81920,
    port_map: [],
    region_id: region,
    persistent: true,
    labels
  }
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url!, "http://localhost")
    let data = ""
    for await (const part of req) data += part
    calls.push({
      path: pathname,
      method: req.method!,
      key: String(req.headers["idempotency-key"]),
      body: data ? JSON.parse(data) : undefined
    })
    res.setHeader("Content-Type", "application/json")
    if (pathname.endsWith("/macos"))
      return res.end(JSON.stringify({ id: box.id, status: "booting" }))
    if (pathname.endsWith("/batch-wait")) return res.end(JSON.stringify({ sandboxes: [box] }))
    if (pathname.endsWith("/stop")) {
      box.status = "stopped"
      return res.end("{}")
    }
    if (pathname.endsWith("/start")) {
      box.status = "running"
      return res.end("{}")
    }
    if (pathname.endsWith("/lifecycle-policy"))
      return res.end(
        JSON.stringify({
          id: box.id,
          lifecycle_policy: {
            wake_on_request: false,
            timeout_at: "2026-12-16T16:00:00Z",
            timeout_seconds: 3600
          }
        })
      )
    if (pathname !== "/sandboxes/sbx_mac") res.statusCode = 404
    return res.end(JSON.stringify(box))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing server address")
  vi.stubEnv("DAYTONA_V2_API_URL", `http://127.0.0.1:${address.port}`)
  return {
    calls,
    close: () => {
      server.close()
    }
  }
}

describe("Daytona macOS", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("creates a persistent Mac from its own image, dropping stale Linux settings and limits", async ({
    onTestFinished
  }) => {
    const api = await macApi()
    onTestFinished(api.close)
    const options = readProfileOptions(
      DAYTONA_DEFINITION,
      { ...mac, cpu: 8, snapshot: "linux", image: "debian", reservation: "res_a" },
      { cpu: 1 }
    )
    expect(options).toEqual({
      ...mac,
      macImage: "base-macos",
      reservation: "res_a",
      pauseAfter: "30"
    })
    const created = await connect().create(spec, options)
    expect(created.platform).toBe("darwin")
    expect(api.calls[0]).toMatchObject({
      method: "POST",
      path: "/sandboxes/macos",
      key: "m1",
      body: {
        image: "base-macos",
        reservation: "res_a",
        region_id: region,
        persistent: true,
        labels,
        lifecycle_policy: { on_timeout: "stop", timeout_seconds: 3600 }
      }
    })
    await created.waitUntilReady?.()
    const reconnected = connect()
    const id = created.providerMachineId
    expect(await reconnected.status(id)).toEqual({ state: "running" })
    const now = Date.parse("2026-12-16T15:00:00Z")
    vi.spyOn(Date, "now").mockReturnValue(now)
    expect(await reconnected.pausing?.keepAlive?.(id, now + 3600000)).toBe("2026-12-16T16:00:00Z")
    expect(api.calls.at(-1)).toMatchObject({ method: "PATCH", body: { timeout_seconds: 3600 } })
  })

  it("never buys a reservation explicitly or starts a stopped Mac for cleanup or a Linux profile", async ({
    onTestFinished
  }) => {
    const api = await macApi()
    onTestFinished(api.close)
    const provider = connect()
    await expect(provider.create(spec, { ...mac, reservation: "new" })).rejects.toThrow("existing")
    const created = await provider.create(spec, { ...mac, macImage: "build-tools" })
    expect(api.calls[0]?.body).toMatchObject({ image: "build-tools" })
    expect(api.calls[0]?.body).not.toHaveProperty("reservation")
    await provider.pausing?.pause(created.providerMachineId)
    expect(await provider.status(created.providerMachineId)).toEqual({ state: "stopped" })
    const pausing = provider.pausing!
    await expect(provider.resume!(created.providerMachineId)).rejects.toThrow("explicitly")
    await expect(pausing.wake(created, spec, mac, "cleanup")).rejects.toThrow("Wake this Mac")
    await expect(pausing.wake(created, spec, { platform: "linux" })).rejects.toThrow(
      "macOS profile"
    )
    expect(api.calls.some((call) => call.path.endsWith("/start"))).toBe(false)
    await pausing.wake(created, spec, mac, "user")
    expect(await provider.status(created.providerMachineId)).toEqual({ state: "running" })
  })

  it("runs a Mac command in the signed-in user shell with private stdin and a server-side deadline", async ({
    onTestFinished
  }) => {
    const api = await macApi()
    onTestFinished(api.close)
    const provider = connect()
    const created = await provider.create(spec, mac)
    let uploaded = ""
    vi.spyOn(FileSystemService.prototype, "writeText").mockImplementation(async (path, text) => {
      uploaded = path
      onTestFinished(() => rm(path, { force: true }))
      await writeFile(path, text, { flag: "wx" })
    })
    vi.spyOn(Sandbox.prototype, "exec").mockImplementation(async (command, options) => {
      if (typeof command === "string" || !command.argv)
        throw new Error("Expected a command with arguments")
      expect(options?.executionTimeoutSeconds).toBe(2)
      expect(command.argv.join(" ")).not.toContain("invite")
      const [program, ...args] = command.argv
      expect(program).toBe("/bin/sh")
      const stdout = execFileSync(program!, args, {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin" }
      })
      return {
        processId: "proc",
        reason: "exited",
        exitCode: 0,
        stdout,
        stderr: "",
        output: stdout,
        logs: []
      }
    })
    const result = await connect().exec(created.providerMachineId, {
      script: `printf "%s " "it's"; cat`,
      stdin: "invite\n",
      timeoutMs: 1500
    })
    expect(result).toEqual({ exitCode: 0, stdout: "it's invite\n", stderr: "" })
    expect(uploaded).not.toEqual("")
    await expect(stat(uploaded)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("keeps self-hosted keys off Daytona Cloud", async () => {
    const provider = daytonaAdapter(daytonaSdkClient).connect({
      ...account,
      apiUrl: "https://daytona.example/api"
    })
    await expect(provider.create(spec, mac)).rejects.toThrow("default Daytona Cloud")
  })
})
