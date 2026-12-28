import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { submission } from "./reader.mjs"
import { worktree } from "./worktree.mjs"

for (const change of ["agent", "checkout", "queue", "cursor", "unavailable"]) {
  test(`final prompt handoff stops on changed session data (${change})`, async (t) => {
    const { root, pages, prompts, detail } = await localServer(t)
    const client = await worktree(root, { live: true })
    t.after(() => client.close())
    const { ticket } = await client.open(sessionId)
    assert.ok(ticket)
    const path = "/v1/sessions/" + sessionId
    const replacement = structuredClone(detail)
    if (change === "agent") replacement.session.agentSessionId = "replacement-agent"
    if (change === "checkout") replacement.session.checkoutId = "alternate"
    if (change === "queue") replacement.promptQueue.push({ id: "later" })
    if (change === "cursor") replacement.eventCursor--
    pages.set(path, {
      toJSON() {
        pages.set(path, change === "unavailable" ? {} : replacement)
        return detail
      }
    })
    const request = { session: sessionId, ticket, text: "Continue", retry: false }
    const response = await submission("@send:" + JSON.stringify(request), client.submit)
    assert.equal(response.delivery, "blocked")
    assert.deepEqual(prompts, [])
  })
}
