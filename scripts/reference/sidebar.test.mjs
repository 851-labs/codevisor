import assert from "node:assert/strict"
import { test } from "node:test"

import { chatsOn, harnessList, openedSession, updateInfo } from "./records.mjs"
import { syncedSettings } from "./settings.mjs"
import { sidebarTours } from "./sidebar.mjs"
import { chatNamed, machines, started } from "./world.mjs"

test("the working sidebar row and the open turn start 108 seconds before the reference clock", () => {
  const chat = chatNamed("Cache prompt prefixes between runs")
  const { session, transcript } = openedSession(chat, machines[0])
  const start = new Date((started - 108) * 1000).toISOString()
  assert.equal(session.workingStartedAt, start)
  assert.equal(transcript.items.at(-1).startedAt, start)
})

test("the three machines expose two server updates and four listed harness updates", () => {
  assert.equal(machines.filter((machine) => updateInfo(machine).updateAvailable).length, 2)
  const updates = machines.flatMap((machine) => {
    const listed = new Set(syncedSettings("harnesses", [], machine).map((entry) => entry.key))
    return harnessList(machine).filter(
      (harness) => listed.has(harness.id) && harness.updateInfo.updateAvailable
    )
  })
  assert.equal(updates.length, 4)
})

const archived = (tour) =>
  machines
    .flatMap((machine) => chatsOn({ ...machine, ...tour?.machines[machine.deviceId] }))
    .filter((chat) => chat.archived)
    .map((chat) => chat.title)

test("the archived transcript has one entry and the expanded sidebar has two", () => {
  assert.deepEqual(archived(), [])
  assert.deepEqual(archived(sidebarTours["chat-archived"]), ["Add an RSS feed to the blog"])
  assert.deepEqual(archived(sidebarTours["sidebar-archived"]), [
    "Add an RSS feed to the blog",
    "Rotate the TLS certificates"
  ])
})

test("Later holds the certificates and Ideas stays empty", () => {
  const tour = sidebarTours["sidebar-sections"]
  const entries = syncedSettings("workspace-sections", [], tour.machines.vps)
  const [later, ideas, member] = entries
  assert.equal(later.value.name, "Later")
  assert.equal(ideas.value.name, "Ideas")
  assert.equal(member.key, "member:" + chatNamed("Rotate the TLS certificates").workspaceId)
  assert.equal(later.key, "section:" + member.value.section)
  assert.equal(entries.length, 3)
})
