import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { action, page, start } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

for (const mode of ["read-only", "interactive"]) {
  test(
    "catalog search is explicit and opens the exact result in " + mode,
    { skip: process.platform === "win32" },
    async (t) => {
      const routes = {}
      const { home, pages, requests } = await managedServer(t, { routes })
      const base = "/v1/plugins/catalog"
      const item = {
        id: "dev.example/issues",
        publisher: "dev.example",
        name: "Issue Tracker",
        source: "popular",
        version: "1.2.3",
        description: "Track work",
        transport: "stdio",
        install: { kind: "bundled" }
      }
      pages.set("/v1/mcps", [])
      pages.set("/v1/sync/mcp-overlays", { namespace: "mcp-overlays", entries: [] })
      routes["GET " + base] = () => ({ status: 200, body: { entries: [] } })
      routes["GET " + base + "?query=Issue%20Tracker"] = () => ({
        status: 200,
        body: { entries: [item] }
      })
      pages.set(base + "/dev.example%2Fissues", item)
      const client = await managedClient(home, mode)
      t.after(() => client.close())
      const open = client.open
      const root = await page(open, start("plugins"))
      const catalog = () => requests.filter((r) => r.includes(base))
      assert.deepEqual(catalog(), [])
      const list = await page(open, action(root, "Browse Plugins"))
      const query = action(list, "Search")
      query.fields[0].value = item.name
      const found = await page(open, query)
      assert.ok(found.groups.some((g) => g.rows.some((r) => r.title === item.name)))
      const detail = await page(open, action(found, "Details"))
      assert.equal(detail.title, item.name)
      assert.deepEqual(catalog(), [
        "GET " + base,
        "GET " + base + "?query=Issue%20Tracker",
        "GET " + base + "/dev.example%2Fissues"
      ])
      assert.ok(requests.every((x) => x.startsWith("GET ")))
    }
  )
}
