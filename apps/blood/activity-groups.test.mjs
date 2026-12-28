import assert from "node:assert/strict"
import { test } from "node:test"

import { readActivity } from "./activity.mjs"

test("mixed groups send only visible, recognized kind overrides and keep integration icons", async () => {
  const route = "work:chat:turn:1"
  const reply = { route: "chat", ok: true, lines: [{ user: false, detail: route }] }
  const calls = [
    { kind: "read", title: "First" },
    { kind: "edit", title: "Change", status: "failed", icon: "book" },
    { kind: "read", title: "Second" },
    { kind: "search", title: "codevisor.skills" },
    { kind: "other", title: "Tool" },
    { kind: "x".repeat(1024), title: "Unknown" },
    { kind: "execute", title: "Run" },
    { kind: "delete", title: "<codevisor-hidden>" }
  ]
  const entries = calls.map((call, position) => ({
    position,
    payload: { sessionUpdate: "tool_call", ...call }
  }))
  const { steps } = await readActivity(route, reply, () => ({
    itemId: "turn",
    revision: 1,
    entries
  }))

  assert.equal(steps.length, 1)
  assert.equal(steps[0].kind, "read")
  assert.deepEqual(steps[0].labels, [
    { text: "First", failed: false },
    { text: "Change", failed: true, kind: "edit" },
    { text: "Second", failed: false },
    { text: "Listed skills", failed: false, icon: "book" },
    { text: "Tool", failed: false, kind: "other" },
    { text: "Unknown", failed: false },
    { text: "Run", failed: false, kind: "execute" }
  ])
})
