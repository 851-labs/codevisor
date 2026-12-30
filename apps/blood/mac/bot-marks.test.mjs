import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "../bot-home-fixture.mjs"
import { managedClient } from "../worktree.mjs"
import { managedServer } from "./managed-fixture.mjs"

for (const mode of ["interactive", "read-only"])
  test(
    "Mac sidebar bot read status in " + mode,
    { skip: process.platform === "win32" },
    async (t) => {
      const { routes, register, session } = botSetup()
      const writes = []
      for (const action of ["read", "unread"])
        routes["POST /v1/sessions/fern-session/" + action] = (body) => {
          writes.push({ action, body })
          session.unreadCount = action === "read" ? 0 : 1
          session.sidebarState = action === "read" ? "idle" : "unread"
          return { status: 200, body: session }
        }
      const { home, pages, requests } = await managedServer(t, { routes })
      register(pages)
      Object.assign(session, {
        origin: "codevisor",
        latestAttentionSequence: 5,
        lastSeenAttentionSequence: 5,
        unreadCount: 0,
        hasUnreadError: false,
        actionRequired: false
      })
      const client = await managedClient(home, mode)
      t.after(() => client.close())
      const row = async () => (await client.open("@bots")).bots[0]
      const first = await row()
      if (mode === "read-only") {
        assert.equal(first.attention.ticket, undefined)
        assert.equal(client.botRead, undefined)
        assert.ok(requests.every((line) => line.startsWith("GET ")))
        return
      }
      const post = (action, entry) =>
        client.botRead("@bot-read:" + action + ":" + entry.attention.ticket)
      assert.equal((await post("unread", first)).ok, true)
      const changed = await row()
      assert.equal(changed.unread, true)
      assert.equal((await post("read", changed)).ok, true)
      assert.equal((await row()).unread, undefined)
      assert.deepEqual(writes, [
        { action: "unread", body: {} },
        { action: "read", body: { throughSequence: 5 } }
      ])
    }
  )
