import assert from "node:assert/strict"
import { test } from "node:test"

import {
  createdAt,
  later,
  messageId as answerId,
  mirrorTranscript,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const queuePath = "/v1/sessions/" + sessionId + "/queue"
const steerId = "885944ca-6498-4674-ad9e-bdd272321178"
const firstId = "e7d930b5-ef11-4d8a-82cc-279291597006"
const lastId = "37e1c54c-3573-41f2-b72c-9a3ce797eef8"
const clientId = "f8d33bbe-abfd-4c2a-a223-7f767a56d97c"

for (const mode of ["read-only", "interactive"]) {
  test(
    `the ${mode} page shows plain prompts in server order and clears a drained queue`,
    posixOnly,
    async (t) => {
      const chat = await activeChat(t, mode)
      const text = "  Compare the two files.\n\tKeep café names intact.  "
      const steer = prompt({ id: steerId, text: "Start with the parser.", steered: true })
      const first = prompt({ text, attachments, clientId })
      const last = prompt({ id: lastId, text: "Summarize the results.", createdAt })
      chat.publish([steer, first, last], [first, last])

      const reply = await chat.open()
      assert.deepEqual(reply.prompts, [
        { id: steerId, text: "Start with the parser.", files: 0, steered: true },
        { id: firstId, text, files: 2, steered: false },
        { id: lastId, text: "Summarize the results.", files: 0, steered: false }
      ])
      if (mode === "interactive") assert.match(reply.queue_ticket, /^\S+$/)
      else assert.equal(reply.queue_ticket, undefined)
      const wire = JSON.stringify(reply)
      assert.equal(wire.includes(clientId), false)
      for (const file of attachments) {
        assert.equal(wire.includes(file.fileId), false)
        assert.equal(wire.includes(file.name), false)
      }

      chat.publish([])
      const drained = await chat.open()
      assert.equal(Object.hasOwn(drained, "prompts"), false)
      if (mode === "interactive") assert.match(drained.queue_ticket, /^\S+$/)
      else assert.equal(drained.queue_ticket, undefined)
    }
  )

  test(`the ${mode} page shows a public command as inert text`, posixOnly, async (t) => {
    const chat = await activeChat(t, mode)
    const text = "/review Queue draft"
    chat.publish([prompt({ text })])
    const reply = await chat.open()
    assert.deepEqual(reply.prompts, [{ id: firstId, text, files: 0, steered: false }])
    assert.equal(reply.ticket, undefined)
  })

  test(`the ${mode} page shows a steer with no pending detail row`, posixOnly, async (t) => {
    const chat = await activeChat(t, mode)
    const text = "Focus on the failure."
    const steer = prompt({ id: steerId, text, steered: true })
    chat.publish([steer], [])

    const reply = await chat.open()
    assert.deepEqual(reply.prompts, [{ id: steerId, text, files: 0, steered: true }])
    if (mode === "interactive") assert.match(reply.queue_ticket, /^\S+$/)
    else assert.equal(reply.queue_ticket, undefined)
  })

  test(`the ${mode} page drops a visible queue when the checkout changes`, posixOnly, async (t) => {
    const chat = await activeChat(t, mode)
    const row = prompt()
    chat.publish([row])
    const current = await chat.open()
    assert.deepEqual(current.prompts, [{ id: firstId, text: row.text, files: 0, steered: false }])

    chat.detail.session.checkoutId = "previous-checkout"
    chat.publish([row])
    assertWithheld(await chat.open(), "stale checkout")
  })

  test(
    `the ${mode} page withholds unsafe prompts even when both sources agree`,
    posixOnly,
    async (t) => {
      const chat = await activeChat(t, mode)
      for (const [reason, fields] of [
        ["hidden metadata", { metadata: { hidden: true } }],
        ["system origin", { origin: "system" }],
        ["agent sender", { sentByAgentId: "other-agent" }],
        ["foreign session", { sessionId: "another-session" }],
        ["hidden event", { text: "<codevisor-event>Queue draft</codevisor-event>" }],
        ["non-public command", { text: "/review Queue draft", visibility: "hidden" }]
      ]) {
        chat.publish([prompt(fields)])
        assertWithheld(await chat.open(), reason)
      }
    }
  )
}

test("a steer cannot share a queue ID with a pending prompt", posixOnly, async (t) => {
  const chat = await activeChat(t, "interactive")
  const row = prompt()
  for (const id of [firstId, firstId.toUpperCase()]) {
    const steer = prompt({ id, text: "Queue draft from a steer", steered: true })
    chat.publish([steer, row], [row])
    assertWithheld(await chat.open(), id)
  }
})

test(
  "disagreeing queue snapshots hide both versions and block follow-ups",
  posixOnly,
  async (t) => {
    const chat = await activeChat(t, "interactive")
    const row = prompt()
    const withImage = prompt({ attachments: [attachments[0]] })
    const withNotes = prompt({ attachments: [attachments[1]] })

    for (const [reason, visible, pending] of [
      ["queue only", [row], []],
      ["detail only", [], [row]],
      ["changed text", [row], [prompt({ text: "Queue draft edited elsewhere" })]],
      ["changed ID", [row], [prompt({ id: lastId })]],
      ["changed file with the same count", [withImage], [withNotes]]
    ]) {
      chat.publish(visible, pending)
      assertWithheld(await chat.open(), reason)
    }

    chat.publish([])
    assert.match((await chat.open()).queue_ticket, /^\S+$/)
  }
)

function assertWithheld(reply, reason) {
  assert.equal(Object.hasOwn(reply, "prompts"), false, reason)
  assert.doesNotMatch(JSON.stringify(reply), /Queue draft/, reason)
  assert.equal(reply.queue_ticket, undefined, reason)
  assert.equal(reply.ticket, undefined, reason)
}

function prompt(fields = {}) {
  return {
    id: firstId,
    sessionId,
    text: "Queue draft",
    createdAt: later,
    updatedAt: later,
    ...fields
  }
}

async function activeChat(t, mode) {
  const { home, detail, pages, requests } = await managedServer(t)
  const navigation = pages.get("/v1/navigation")
  setSession({ navigation, detail }, { sidebarState: "inProgress", workingStartedAt: createdAt })
  Object.assign(detail.items.at(-1), {
    id: answerId,
    turnId: "review-turn",
    startedAt: createdAt,
    isGenerating: true
  })
  detail.eventCursor = navigation.eventCursor
  mirrorTranscript(detail)

  const client = await managedClient(home, mode)
  t.after(() => client.close())

  function publish(visible, pending = visible) {
    pages.set(queuePath, visible)
    detail.promptQueue = structuredClone(pending)
    detail.eventCursor++
    navigation.eventCursor++
  }

  async function open() {
    const reply = await client.open(sessionId)
    assert.equal(reply.ok, true)
    assert.equal(reply.route, sessionId)
    assert.deepEqual(
      requests.filter((request) => !request.startsWith("GET ")),
      []
    )
    return reply
  }

  return { detail, publish, open }
}

test(
  "read-only refresh watches activity before a queue exists and carries the final cursor",
  posixOnly,
  async (t) => {
    const chat = await activeChat(t, "read-only")
    chat.publish([])
    const initial = await chat.open()
    assert.equal(initial.following, true)
    assert.equal(initial.cursor, chat.detail.eventCursor)
    chat.publish([prompt()])
    const pending = await chat.open()
    assert.equal(pending.prompts.length, 1)
    assert.ok(pending.cursor > initial.cursor)
    chat.detail.session.sidebarState = "idle"
    chat.detail.items.at(-1).isGenerating = false
    mirrorTranscript(chat.detail)
    chat.publish([])
    const drained = await chat.open()
    assert.ok(!drained.following)
    assert.ok(!drained.prompts)
    assert.equal(drained.cursor, chat.detail.eventCursor)
  }
)
