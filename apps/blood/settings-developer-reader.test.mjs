import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { action, line, page, start, failure } from "./settings-transport-fixture.mjs"
import { settingsPutPath } from "./settings-transport.mjs"
import { managedClient } from "./worktree.mjs"

const getRow = (panel) =>
  panel.groups.flatMap((g) => g.rows).find((r) => r.title === "Developer Mode")

test("the local settings writer only admits supported developer preferences", () => {
  assert.equal(settingsPutPath("feature-flags/developerMode"), true)
  for (const value of [
    "",
    "unknown",
    "Voice",
    "developerMode?enabled=true",
    "%64eveloperMode",
    "../skills"
  ])
    assert.equal(settingsPutPath("feature-flags/" + value), false)
})

for (const mode of ["read-only", "interactive"]) {
  test(
    "Developer in " + mode + " mode respects the selected machine and confirmed choice",
    { skip: process.platform === "win32" },
    async (t) => {
      const flag = {
        id: "developerMode",
        enabled: false,
        title: "Developer Mode",
        description: "Show developer tools."
      }
      const path = "PUT /v1/feature-flags/developerMode"
      const { home, pages, requests } = await managedServer(t, {
        routes: {
          [path]: (body) => {
            assert.deepEqual(body, { enabled: true })
            flag.enabled = body.enabled
            return { status: 200, body: flag }
          }
        }
      })
      pages.set("/v1/feature-flags", { flags: [flag] })
      pages.set("/v1/sync/settings", { namespace: "settings", entries: [] })
      const client = await managedClient(home, mode)
      t.after(() => client.close())
      const open = client.open
      const config = await page(open, start("developer"))
      assert.equal(getRow(config).checked, false)
      const changes = () => requests.filter((x) => !x.startsWith("GET "))
      assert.deepEqual(changes(), [])
      if (mode === "read-only") {
        assert.deepEqual(getRow(config).actions, [])
        return
      }
      const request = action(config, "Turn On")
      assert.equal(request.confirmed, true)
      assert.deepEqual(await open(line({ ...request, confirmed: false })), failure)
      assert.deepEqual(changes(), [])
      const changed = await page(open, request)
      assert.equal(getRow(changed).checked, true)
      assert.deepEqual(await open(line(request)), failure)
      assert.deepEqual(changes(), [path])
    }
  )
}
