import { jsonRequest, makeServices, run, startWithApp } from "@codevisor/server/src/test-support.js"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import { PATIENCE } from "./tool-machine.js"

const OFF = { enabled: false }
const at = (wallMs: number) => ({ wallMs, counter: 0, deviceId: "phone" })

const startedOn = async (kind: "local" | "remote") => {
  const { services } = await makeServices("machine-abc")
  await run(
    services.db.mergeSyncEntries("mcp-overlays", [
      { key: "enable|local|GitHub", value: OFF, timestamp: at(1) },
      { key: "enable|local|Kept", value: OFF, timestamp: at(2) },
      { key: "enable|machine-abc|Kept", value: OFF, timestamp: at(3) },
      { key: "enable|machine-xyz|GitHub", value: OFF, timestamp: at(4) },
      { key: "enable|local|Gone", value: null, deleted: true, timestamp: at(5) },
      { key: "enable|local|", value: OFF, timestamp: at(6) }
    ])
  )
  await run(
    services.db.mergeSyncEntries("harness-accounts", [
      { key: "local", value: { accounts: [] }, timestamp: at(1) }
    ])
  )
  const server = await startWithApp(services, undefined, { id: "machine-abc", kind })
  const live = async (group: string): Promise<ReadonlyArray<string>> => {
    const { entries } = shaped<{
      entries: ReadonlyArray<{ key: string; deleted?: boolean }>
    }>((await jsonRequest(server, `/v1/sync/${group}`)).body)
    return entries
      .filter(({ deleted }) => deleted !== true)
      .map(({ key }) => key)
      .toSorted()
  }
  const stop = () => run(server.close)
  const kept = async (group: string) =>
    (await run(services.db.getSyncEntries(group))).map(({ key }) => key)
  return { live, stop, kept }
}

test("moves the synced entries of an old install under the machine's own id", async () => {
  const { live } = await startedOn("local")

  await vi.waitFor(async () => {
    expect(await live("mcp-overlays")).toEqual([
      "enable|local|",
      "enable|machine-abc|GitHub",
      "enable|machine-abc|Kept",
      "enable|machine-xyz|GitHub"
    ])
  }, PATIENCE)
  await vi.waitFor(
    async () => expect(await live("harness-accounts")).not.toContain("local"),
    PATIENCE
  )
})

test("never lets a remote machine claim an old install's entries", async () => {
  const { kept, stop } = await startedOn("remote")

  await stop()

  expect(await kept("mcp-overlays")).not.toContain("enable|machine-abc|GitHub")
  expect(await kept("harness-accounts")).toContain("local")
})
