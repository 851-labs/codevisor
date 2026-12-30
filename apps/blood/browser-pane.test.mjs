import assert from "node:assert/strict"
import { test } from "node:test"

import { createdAt } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

for (const mode of ["read-only", "interactive"]) {
  test(
    "browser tabs in " + mode + " only receive the origin with no saved path or credentials",
    async (t) => {
      const portable = process.platform === "win32"
      const server = await (portable ? localServer : managedServer)(t)
      const navigation = server.pages.get("/v1/navigation")
      const pane = {
        paneType: "browser",
        workspaceId: "workspace",
        providerId: "codevisor",
        title: "Browser",
        createdAt
      }
      const items = [
        ["local", "http://127.0.0.1:9100/project/private?session=hidden"],
        ["public", "https://example.test/private#hidden"],
        ["invalid", "https://user:hidden@example.test/"],
        ["file", "file:///tmp/private"]
      ]
      for (const [id, url] of items)
        navigation.panes.push({ ...pane, id, position: id, metadata: JSON.stringify({ url }) })
      let client
      if (portable) client = await worktree(server.root, { live: mode === "interactive" })
      else client = await managedClient(server.home, mode)
      t.after(() => client.close())
      const { snapshot } = client
      assert.equal(snapshot.browser_access, mode === "interactive" ? true : undefined)
      const tabs = snapshot.workspaces.flatMap((row) => row.tabs)
      const sites = tabs.filter((tab) => tab.kind === "browser")
      const origin = (id) => sites.find((tab) => tab.id === "browser:" + id).detail
      assert.equal(origin("local"), "http://127.0.0.1:9100")
      assert.equal(origin("public"), "https://example.test")
      assert.equal(origin("invalid"), "")
      assert.equal(origin("file"), "")
      assert.doesNotMatch(JSON.stringify(sites), /private|hidden/)
      assert.ok(server.requests.every((r) => r.startsWith("GET ")))
    }
  )
}
