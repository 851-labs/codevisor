import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  apiFetch,
  cloudEndpointUrl,
  readCloudEndpoints,
  refreshCloudEndpoints
} from "./cloud-endpoints.js"

const server = "https://cloud.codevisor.dev"
let directory = ""
let path = ""

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "cloud-endpoints-"))
  path = join(directory, "cloud-endpoints.json")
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

  it("lets an unreachable api address fail the call, with no retry on the server", async () => {
    await refreshCloudEndpoints(discovery(advertised), server, path)
    const seen: string[] = []
    const send = apiFetch(
      async (url) => {
        seen.push(url)
        throw new TypeError("fetch failed")
      },
      server,
      () => readCloudEndpoints(path, server)
    )

    await expect(send(`${server}/api/machines`)).rejects.toThrow("fetch failed")
    expect(seen).toEqual(["https://api.codevisor.dev/api/machines"])
  })

  it("uses the realtime address while discovery advertises it, and the server otherwise", () => {
    const stored = { serverUrl: server, ...advertised }
    expect(cloudEndpointUrl(stored, server, "realtime")).toBe("https://realtime.codevisor.dev")
    expect(cloudEndpointUrl(undefined, server, "realtime")).toBe(server)
  })
})
