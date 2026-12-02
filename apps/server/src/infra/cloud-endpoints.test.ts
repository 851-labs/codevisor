import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  apiFetch,
  cloudEndpointUrl,
  markCloudEndpointDown,
  readCloudEndpoints,
  refreshCloudEndpoints,
  resetCloudEndpointHealth
} from "./cloud-endpoints.js"

const server = "https://cloud.codevisor.dev"
let directory = ""
let path = ""

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "cloud-endpoints-"))
  path = join(directory, "cloud-endpoints.json")
  resetCloudEndpointHealth()
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const discovery = (endpoints?: unknown) => async () =>
  Response.json({ service: "codevisor-cloud", ...(endpoints === undefined ? {} : { endpoints }) })

const advertised = { api: "https://api.codevisor.dev", realtime: "https://realtime.codevisor.dev" }

describe("the machine's cloud endpoints", () => {
  it("stores what discovery advertises for this server, and forgets it when discovery stops", async () => {
    await refreshCloudEndpoints(discovery(advertised), server, path)
    expect(await readCloudEndpoints(path, server)).toEqual({ serverUrl: server, ...advertised })
    expect(await readCloudEndpoints(path, "https://elsewhere.example")).toBeUndefined()

    await refreshCloudEndpoints(discovery(), server, path)
    expect(await readCloudEndpoints(path, server)).toBeUndefined()
  })

  it("sends API calls to the api address and keeps discovery on the server", async () => {
    await refreshCloudEndpoints(discovery(advertised), server, path)
    const seen: string[] = []
    const send = apiFetch(
      async (url) => {
        seen.push(url)
        return new Response("ok")
      },
      server,
      () => readCloudEndpoints(path, server)
    )

    await send(`${server}/api/machine/credentials/x`, { method: "POST", body: "{}" })
    await send(`${server}/.well-known/codevisor`)
    await send("https://github.com/x")

    expect(seen).toEqual([
      "https://api.codevisor.dev/api/machine/credentials/x",
      `${server}/.well-known/codevisor`,
      "https://github.com/x"
    ])
  })

  it("falls back to the server when the api address can't be reached, and stays there for a while", async () => {
    await refreshCloudEndpoints(discovery(advertised), server, path)
    const seen: string[] = []
    const send = apiFetch(
      async (url) => {
        seen.push(url)
        if (url.startsWith("https://api.")) throw new TypeError("fetch failed")
        return new Response("ok")
      },
      server,
      () => readCloudEndpoints(path, server)
    )

    expect(await (await send(`${server}/api/machines`)).text()).toBe("ok")
    await send(`${server}/api/machines`)
    expect(seen).toEqual([
      "https://api.codevisor.dev/api/machines",
      `${server}/api/machines`,
      `${server}/api/machines`
    ])
  })

  it("uses the realtime address until it's marked unreachable, then the server", () => {
    const stored = { serverUrl: server, ...advertised }
    expect(cloudEndpointUrl(stored, server, "realtime", 0)).toBe("https://realtime.codevisor.dev")
    markCloudEndpointDown("https://realtime.codevisor.dev", 0)
    expect(cloudEndpointUrl(stored, server, "realtime", 1_000)).toBe(server)
    expect(cloudEndpointUrl(stored, server, "realtime", 5 * 60_000 + 1)).toBe(
      "https://realtime.codevisor.dev"
    )
    expect(cloudEndpointUrl(undefined, server, "realtime")).toBe(server)
  })
})

describe("a slow api address", () => {
  it("gives up on it after a short wait and retries on the server without the expired signal", async () => {
    await refreshCloudEndpoints(discovery(advertised), server, path)
    const seen: string[] = []
    const send = apiFetch(
      async (url, init) => {
        seen.push(url)
        if (url.startsWith("https://api.")) {
          await new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason))
          )
        }
        expect(init?.signal?.aborted ?? false).toBe(false)
        return new Response("ok")
      },
      server,
      () => readCloudEndpoints(path, server)
    )

    vi.useFakeTimers()
    const pending = send(`${server}/api/machines`)
    await vi.advanceTimersByTimeAsync(10_000)
    vi.useRealTimers()
    expect(await (await pending).text()).toBe("ok")
    expect(seen).toEqual(["https://api.codevisor.dev/api/machines", `${server}/api/machines`])
  })
})
