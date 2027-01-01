import { expect, it } from "vitest"

import { registerMachine } from "../src/hub-registry.js"
import { machinePresence, machineRow } from "../src/hub-schema.js"
import { withHubStorage } from "./hub-port-test-support.js"

it("remembers the release channel a machine reports, and forgets it when it stops", async () => {
  const channels = await withHubStorage((sql) => {
    const device = { deviceId: "m-1", kind: "machine" as const, name: "Studio", publicKey: "key" }
    const features = { peerAware: true, connectedAgents: false }
    const reported = (releaseChannel?: "stable" | "alpha") => {
      registerMachine(
        sql,
        "m-1",
        { ...device, ...(releaseChannel && { releaseChannel }) },
        features
      )
      const row = machineRow(sql, "m-1")
      return row && machinePresence(row, true).releaseChannel
    }
    return [reported("alpha"), reported("stable"), reported()]
  })

  expect(channels).toEqual(["alpha", "stable", undefined])
})
