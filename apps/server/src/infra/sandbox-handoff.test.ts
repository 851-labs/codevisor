import type { Sandbox } from "@codevisor/api"
import { describe, expect, it } from "vitest"

import { makeServices } from "../test-support.js"
import { handOffCloudSandboxes } from "./sandbox-handoff.js"
import { makeSandboxSettings } from "./sandbox-settings.js"
import { makeSandboxRecordStore, managedHere } from "./sandbox-store.js"

const record = (id: string, provider: Sandbox["provider"]): Sandbox => ({
  id,
  provider,
  name: id,
  projectId: "project-1",
  state: "ready",
  createdAt: "2026-12-01T00:00:00.000Z"
})

const machine = async () => {
  const { services } = await makeServices("server-mac")
  const settings = makeSandboxSettings(services.db, "server-mac")
  const records = makeSandboxRecordStore(services.db, { serverId: "server-mac" })
  await settings.putAccount({
    id: "daytona-account",
    provider: "daytona",
    values: { apiKey: "dtn_key" },
    createdAt: "2026-12-01T00:00:00.000Z"
  })
  await settings.putProfile({
    id: "tart-profile",
    name: "Mac VM",
    provider: "tart",
    values: {},
    createdAt: "2026-12-01T00:00:00.000Z"
  })
  await records.put(record("on-daytona", "daytona"))
  await records.put(record("on-tart", "tart"))
  return { settings, records }
}

describe("handing today's cloud sandboxes to Codevisor Cloud", () => {
  it("moves only cloud providers, and forgets them here only once the cloud has them", async () => {
    const { settings, records } = await machine()
    const sent: unknown[] = []

    await expect(
      handOffCloudSandboxes({
        settings,
        records,
        cloud: { request: async () => Promise.reject(new Error("offline")) }
      })
    ).rejects.toThrow("offline")
    expect((await records.list()).map((sandbox) => sandbox.id)).toEqual(["on-daytona", "on-tart"])

    const handed = await handOffCloudSandboxes({
      settings,
      records,
      cloud: {
        request: async (_method, _path, body) => {
          sent.push(body)
          return { adopted: 1 }
        }
      }
    })

    expect(sent).toEqual([
      {
        accounts: [expect.objectContaining({ id: "daytona-account" })],
        profiles: [],
        sandboxes: [record("on-daytona", "daytona")]
      }
    ])
    expect(handed.sandboxes).toBe(1)
    expect((await records.list()).map((sandbox) => sandbox.id)).toEqual(["on-tart"])
    expect((await settings.accounts()).map((account) => account.id)).toEqual([])
    expect((await settings.profiles()).map((profile) => profile.id)).toEqual(["tart-profile"])
  })

  it("never lets this machine manage a cloud provider's sandbox", async () => {
    const { records } = await machine()

    expect((await managedHere(records).list()).map((sandbox) => sandbox.id)).toEqual(["on-tart"])
    expect(await managedHere(records).get("on-daytona")).toBeUndefined()
  })
})
