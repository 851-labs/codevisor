import assert from "node:assert/strict"
import { test } from "node:test"

import { conversation } from "../conversation.mjs"
import { mirrorTranscript, sessionId } from "../delivery-fixture.mjs"
import { acceptsManagedBoot, managedRecord } from "../managed-record.mjs"
import { acceptsBoot } from "../records.mjs"
import { projectNavigation } from "../workspaces.mjs"
import { read } from "../worktree-http.mjs"
import { managedServer } from "./managed-fixture.mjs"

const posixOnly = { skip: process.platform === "win32" }

test("a managed boot serves a local workspace and chat over loopback", posixOnly, async (t) => {
  const { root, record, pages, detail } = await managedServer(t)
  const rows = pages.get("/v1/navigation").workspaces
  rows.push({ ...rows[0], id: "other", serverId: "remote" })
  detail.items.at(-1).text = "Ready for review"
  mirrorTranscript(detail)

  const { get, health, info } = await readBoot(t, record)
  assert.equal(acceptsManagedBoot(record, health, info), true)
  assert.equal(acceptsBoot(record, health, info), false)

  const { workspaces, routes } = projectNavigation(info, await get("navigation"))
  assert.deepEqual(
    workspaces.map((row) => row.id),
    ["workspace"]
  )
  const id = workspaces[0].home.id
  assert.equal(id, sessionId)
  const route = routes.get(id)
  assert.equal(route.root, root)

  const reply = conversation(route, await get("sessions/" + id))
  assert.equal(reply.route, sessionId)
  assert.deepEqual(
    reply.lines.map(({ user, text }) => [user, text]),
    [
      [true, "private prompt"],
      [false, "Ready for review"]
    ]
  )
})

test("two homes in the same process keep their managed boots separate", posixOnly, async (t) => {
  const first = await managedServer(t)
  const second = await managedServer(t)
  for (const [local, other] of [
    [first, second],
    [second, first]
  ]) {
    const { health, info } = await readBoot(t, managedRecord(local.home))
    assert.equal(health.processId, other.record.pid)
    assert.equal(acceptsManagedBoot(local.record, health, info), true)
    assert.equal(acceptsManagedBoot(other.record, health, info), false)
  }
})

async function readBoot(t, { port }) {
  const get = (route) => read(port, route, undefined, t.signal)
  const health = await get("health")
  const info = await get("info")
  return { get, health, info }
}
