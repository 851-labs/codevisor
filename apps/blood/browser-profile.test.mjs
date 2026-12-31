import assert from "node:assert/strict"
import { test } from "node:test"

import { browserProfile } from "./browser-profile.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const info = { kind: "local", id: "local-2", machineId: "new-mac", cloudDeviceId: "device-A" }

test("browser history follows the local installation and enrolled device across restarts", () => {
  const key = browserProfile(info)
  assert.match(key, /^[0-9a-f]{64}$/)
  assert.equal(browserProfile({ ...info, name: "Another name", version: "next" }), key)
  for (const change of [
    { id: "local-3" },
    { machineId: "NEW-MAC" },
    { cloudDeviceId: "device-B" },
    { cloudDeviceId: null }
  ])
    assert.notEqual(browserProfile({ ...info, ...change }), key)
  const unenrolled = browserProfile({ ...info, cloudDeviceId: undefined })
  assert.match(unenrolled, /^[0-9a-f]{64}$/)
  assert.equal(unenrolled, browserProfile({ ...info, cloudDeviceId: null }))
})

test("invalid identities cannot share a fallback browser profile", () => {
  for (const change of [
    { kind: "remote" },
    { id: "" },
    { machineId: "../other" },
    { cloudDeviceId: [] },
    { cloudDeviceId: "" }
  ])
    assert.equal(browserProfile({ ...info, ...change }), undefined)
  assert.equal(browserProfile(undefined), undefined)
})

for (const mode of ["read-only", "interactive"]) {
  test("managed " + mode + " exposes a history store only on an interactive Mac", async (t) => {
    const { home, pages } = await managedServer(t)
    const machine = pages.get("/v1/info")
    machine.cloudDeviceId = "enrolled"
    const client = await managedClient(home, mode)
    t.after(() => client.close())
    assert.equal(
      client.snapshot.browser_profile,
      mode === "interactive" && process.platform === "darwin" ? browserProfile(machine) : undefined
    )
  })
}

for (const options of [{ live: true }, {}, { frame: { "new-tab": true } }]) {
  test(
    "worktree " + JSON.stringify(options) + " cannot request a saved browser profile",
    async (t) => {
      const { root } = await localServer(t)
      const client = await worktree(root, options)
      t.after(() => client.close())
      assert.equal(client.snapshot.browser_profile, undefined)
    }
  )
}
