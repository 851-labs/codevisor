import assert from "node:assert/strict"
import { test } from "node:test"

import { conversation } from "./conversation.mjs"
import { chat, createdAt, later, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { destination } from "./delivery-rules.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient } from "./worktree.mjs"

function compacted(detail) {
  const item = detail.items.at(-1)
  delete item.phase
  Object.assign(item, {
    text: "",
    turnId: "turn-1",
    startedAt: createdAt,
    endedAt: later,
    stopReason: "end_turn",
    compaction: "completed"
  })
  detail.items[0].text = "/compact"
  mirrorTranscript(detail)
}

function setup() {
  const page = chat()
  compacted(page.detail)
  return page
}

test("a completed compaction gets a marker and can be followed by another prompt", () => {
  const { expected, navigation, detail } = setup()
  assert.equal(destination(expected, navigation, detail)?.sessionId, sessionId)
  const { lines } = conversation(expected, detail)
  assert.equal(lines[0].text, "/compact")
  assert.deepEqual(lines[1], {
    user: false,
    text: "Context compacted",
    notice: true,
    compacted: true
  })
})

test("partial, hidden, mixed and cancelled turns do not prove compact completion", () => {
  for (const change of [
    { text: "mixed" },
    { compaction: "started" },
    { compaction: "failed" },
    { phase: "commentary" },
    { isGenerating: true },
    { endedAt: undefined },
    { stopReason: "cancelled" },
    { stopKind: "interrupted" },
    { textResource: {} },
    { planDocument: "draft" },
    { private: true },
    { metadata: { hidden: true } },
    { interactions: [{ kind: "question" }] }
  ]) {
    const { expected, navigation, detail } = setup()
    Object.assign(detail.items.at(-1), change)
    mirrorTranscript(detail)
    assert.equal(destination(expected, navigation, detail), undefined, JSON.stringify(change))
    assert.ok(
      !conversation(expected, detail).lines.some((l) => l.compacted),
      JSON.stringify(change)
    )
  }
})

test("a conflicting mirrored snapshot cannot create a compaction or reenable send", () => {
  const { expected, navigation, detail } = setup()
  detail.conversation.at(-1).text = "other"
  assert.equal(destination(expected, navigation, detail), undefined)
  assert.ok(!conversation(expected, detail).lines.some((l) => l.compacted))
})

async function start(t, commands) {
  const server = await managedServer(t)
  server.detail.skills = { invocationPrefix: "$", skills: [], commands }
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const page = await client.open(sessionId)
  const send = (text, files = []) =>
    client.submit({ session: sessionId, ticket: page.ticket, text, files, retry: false })
  return { ...server, client, page, send }
}

test("only an advertised bare command can compact and it can be sent once", async (t) => {
  const { send, page, prompts, files } = await start(t, ["compact"])
  assert.equal(page.skills[0].command, true)
  assert.equal(page.skills[0].invocation, "/compact")
  for (const text of ["/compact now", " /compact", "/compact ", "/compact\n", "/fork", "/plan"]) {
    assert.equal(await send(text), "blocked")
  }
  assert.equal(await send("/compact", ["15bba83b-a15f-4563-95ef-004e53b89857"]), "blocked")
  assert.deepEqual(files, [])
  assert.deepEqual(prompts, [])
  assert.equal(await send("/compact"), "accepted")
  assert.equal(await send("/compact"), "accepted")
  assert.deepEqual(
    prompts.map((p) => [p.text, p.delivery]),
    [["/compact", "queue"]]
  )
})

test("unavailable and withdrawn compact capabilities refuse to post", async (t) => {
  const { send, prompts, detail } = await start(t, ["compact"])
  detail.skills.commands = []
  assert.equal(await send("/compact"), "blocked")
  assert.deepEqual(prompts, [])
  const other = await start(t, ["fork"])
  assert.equal(other.page.skills, undefined)
  assert.equal(await other.send("/compact"), "blocked")
  assert.deepEqual(other.prompts, [])
})

test("after a persisted compact echo the next prompt uses a fresh ticket", async (t) => {
  const { client, page, send, prompts, detail } = await start(t, ["compact"])
  assert.equal(await send("/compact"), "accepted")
  const [user, assistant] = detail.items
  detail.items = [
    { ...user, id: "new-user", messageId: page.ticket, sequence: 3 },
    { ...assistant, id: "new-assistant", sequence: 4 }
  ]
  compacted(detail)
  detail.eventCursor += 2
  const next = await client.open(sessionId)
  assert.equal(next.confirmed, page.ticket)
  assert.ok(next.ticket && next.ticket !== page.ticket)
  assert.equal(next.lines.at(-1).compacted, true)
  assert.equal(
    await client.submit({
      session: sessionId,
      ticket: next.ticket,
      text: "Keep going",
      files: [],
      retry: false
    }),
    "accepted"
  )
  assert.deepEqual(
    prompts.map((p) => p.text),
    ["/compact", "Keep going"]
  )
})
