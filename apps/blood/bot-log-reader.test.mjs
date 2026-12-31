import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { botTranscript } from "./bot-log-fixture.mjs"
import { botLogRoute } from "./bot-log-reader.mjs"
import { openRoute } from "./reader-routes.mjs"
import { managedClient, worktree } from "./worktree.mjs"

async function start(t, mode = "read-only") {
  const scene = await botTranscript(t)
  const client = await (process.platform === "win32"
    ? worktree(scene.root, { live: mode === "interactive" })
    : managedClient(scene.home, mode))
  t.after(() => client.close())
  const open = (id) => client.open(id)
  await open("@bots")
  const home = await open("bot:fern")
  assert.ok(home.bot_scope)
  const info = () => open("info:bot:fern")
  const read = async (id) => {
    for (let n = 0; n < 10000; n++) {
      const result = await open(id)
      assert.equal(result.route, id)
      if (!result.waiting) return result
      await setImmediate()
    }
    throw new Error("Transcript request did not finish")
  }
  return { ...scene, open, info, read }
}

test("full transcripts require a verified personal bot and enabled Developer Mode", async (t) => {
  const s = await start(t)
  s.feature.enabled = false
  const off = await s.info()
  assert.equal(off.details.transcript, undefined)
  assert.equal(off.details.project, "Fern")
  s.feature.enabled = true
  const id = (await s.info()).details.transcript
  assert.match(id, /^@bot-log:/)
  assert.deepEqual(botLogRoute(id), { id })
  assert.ok(openRoute(id))
  assert.equal((await s.info()).details.transcript, id)
  assert.doesNotMatch(id, /fern|session/)
  for (const suffix of [
    ":before:0",
    ":before:01",
    ":before:9007199254740992",
    ":before:1:foo",
    ":work:",
    ":work:foreign:id:-1",
    "\n",
    "/latest"
  ])
    assert.equal(openRoute(id + suffix), false)
  await assert.rejects(s.open("@bot-log:12345678-1234-4321-8123-abcd1234abcd"))
})

for (const mode of ["read-only", "interactive"])
  test(
    "full bot transcript pages survive navigation in " +
      mode +
      " mode without acknowledging messages",
    async (t) => {
      const s = await start(t, mode)
      const id = (await s.info()).details.transcript
      const stamp = s.requests.length
      assert.deepEqual(await s.open(id), { ok: true, route: id, waiting: true })
      const reply = await s.read(id)
      assert.equal(reply.ok, true)
      assert.equal(reply.cursor, 10)
      assert.equal(reply.log.through, 6)
      assert.equal(reply.log.before, "3")
      assert.deepEqual(
        reply.log.rows.map((row) => row.kind),
        ["user", "answer", "user", "answer"]
      )
      assert.equal(reply.log.rows[1].detail, "work:fern-session:line-4:3")
      assert.doesNotMatch(JSON.stringify(reply), /private-|fern-home|fern-project|fern-directory/)
      await s.open("@bots")
      assert.equal((await s.read(id + ":before:2")).ok, false)
      const result = await s.read(id + ":before:3")
      assert.equal(result.ok, true)
      assert.equal(result.log.before, "")
      assert.deepEqual(
        result.log.rows.map((row) => row.position),
        [1, 2]
      )
      assert.equal(s.requests.filter((req) => req === s.history).length, 1)
      assert.deepEqual(await s.read(id), reply)
      assert.ok(s.requests.slice(stamp).every((req) => req.startsWith("GET ")))
    }
  )

test("activity and tool results are tied to the displayed session, turn, revision and content", async (t) => {
  const s = await start(t)
  const id = (await s.info()).details.transcript
  const key = id + ":work:fern-session:line-4:3"
  assert.equal((await s.read(key)).ok, false)
  const newest = await s.read(id)
  assert.equal(id + ":" + newest.log.rows[1].detail, key)
  assert.equal((await s.read(id + ":work:fern-session:line-4:4")).ok, false)
  assert.equal((await s.read(id + ":work:other:line-4:3")).ok, false)
  assert.ok(!s.requests.some((req) => req.includes("/details")))
  const reply = await s.read(key)
  assert.equal(reply.ok, true)
  assert.equal(reply.steps[0].text, s.activity.entries[0].payload.text)
  assert.equal(reply.steps[1].kind, "read")
  assert.doesNotMatch(JSON.stringify(reply), /private-|Both palettes passed/)
  const target = id + ":" + reply.steps[1].result
  assert.equal((await s.read(target)).output, "Both palettes passed.")
  s.activity.entries[1].payload.content[0].content.text = "New"
  assert.equal((await s.read(target)).ok, false)
  s.page.items[1].revision++
  assert.equal((await s.read(key)).ok, false)
  assert.ok(s.requests.every((req) => req.startsWith("GET ")))
})

test("bot transcript omits private, nested, unresolved and unverified activity", async (t) => {
  const s = await start(t)
  const id = (await s.info()).details.transcript
  const newest = await s.read(id)
  const key = id + ":" + newest.log.rows[1].detail
  const tool = s.activity.entries[1]
  for (const hidden of [
    { isPrivate: true },
    { parentToolCallId: "outer" },
    { stateRevision: 8 },
    { isSnapshot: false }
  ]) {
    s.activity.entries[1] = {
      ...tool,
      payload: { ...tool.payload, title: "Read confidential.md", ...hidden }
    }
    const result = await s.read(key)
    assert.equal(result.ok, true)
    assert.equal(result.steps.length, 1)
    assert.doesNotMatch(JSON.stringify(result), /confidential|private-|Both palettes/)
  }
  s.activity.sessionId = "another"
  assert.equal((await s.read(key)).ok, false)
})

for (const [kind, change] of [
  [
    "disable Developer Mode",
    (s) => {
      s.feature.enabled = false
    }
  ],
  [
    "replace the bot",
    (s) => {
      s.bot.createdAt = "2026-11-10T12:35:56.000Z"
    }
  ],
  [
    "archive the session",
    (s) => {
      s.page.session.archivedAt = s.bot.createdAt
    }
  ],
  [
    "rebind the checkout",
    (s) => {
      s.page.session.checkoutId = "foreign"
    }
  ],
  [
    "mark the session private",
    (s) => {
      s.session.metadata = { private: true }
    }
  ],
  [
    "roll the session cursor back",
    (s) => {
      s.page.eventCursor = 5
    }
  ],
  [
    "roll navigation back",
    (s) => {
      s.navigation.eventCursor--
    }
  ]
])
  test("bot transcript refuses a stale window after we " + kind, async (t) => {
    const s = await start(t)
    const id = (await s.info()).details.transcript
    assert.equal((await s.read(id)).ok, true)
    change(s)
    assert.deepEqual(await s.read(id), { ok: false, route: id })
  })

test("revoking Developer Mode during a previous-page request drops the pending reply", async (t) => {
  const s = await start(t)
  const id = (await s.info()).details.transcript
  await s.read(id)
  s.routes[s.history] = () => {
    s.feature.enabled = false
    return { status: 200, body: s.older }
  }
  const history = id + ":before:3"
  assert.deepEqual(await s.read(history), { ok: false, route: history })
})

test("older bot rows never replace newer ones or disclose a different session", async (t) => {
  const s = await start(t)
  const id = (await s.info()).details.transcript
  await s.read(id)
  const history = id + ":before:3"
  const original = structuredClone(s.older)
  for (const patch of [
    { hasNewer: false },
    { eventCursor: 11 },
    { session: s.session },
    { hasMore: true, nextBefore: "4" },
    { items: [{ ...original.items[0], sequence: 3 }] },
    { items: [{ ...original.items[0], sessionId: "foreign" }] }
  ]) {
    Object.assign(s.older, patch)
    assert.deepEqual(await s.read(history), { ok: false, route: history })
    for (const key of Object.keys(patch)) delete s.older[key]
    Object.assign(s.older, original)
  }
  assert.equal((await s.read(history)).ok, true)
})

test("bot transcript activity excludes signed URLs from commands, progress and tool results", async (t) => {
  const s = await start(t)
  const id = (await s.info()).details.transcript
  const newest = await s.read(id)
  const key = id + ":" + newest.log.rows[1].detail
  const unsafe = "Ran curl https://example.test/?sig=demo"
  const [note, call] = s.activity.entries.map((row) => row.payload)
  note.text = unsafe
  note.totalLength = unsafe.length
  call.content[0].content.text = unsafe
  const partial = await s.read(key)
  assert.equal(partial.ok, true)
  assert.equal(partial.steps.length, 1)
  assert.equal(partial.steps[0].result, undefined)
  assert.doesNotMatch(JSON.stringify(partial), /example|demo/)
  call.title = unsafe
  const none = await s.read(key)
  assert.deepEqual(none.steps, [])
  assert.doesNotMatch(JSON.stringify(none), /example|demo/)
})

function extended(s, tail = "t") {
  const row = s.page.items[1]
  const prefix = "a".repeat(24000)
  const text = prefix + tail
  const count = Math.ceil(text.length / 8192)
  row.text = prefix
  s.page.conversation[1].text = prefix
  row.messageId = s.page.conversation[1].messageId = "garden"
  const field = {
    name: "text",
    encoding: "text",
    revision: 7,
    generation: 4,
    pageCount: count,
    sizeBytes: text.length * 2
  }
  row.textResource = { entryKey: "message::garden", itemId: row.id, fields: [field] }
  const chunks = []
  for (let i = 0; i < count; i++) {
    const body = {
      encoding: "text",
      revision: 4,
      position: i,
      text: text.slice(i * 8192, (i + 1) * 8192)
    }
    if (i < count - 1) body.nextPosition = i + 1
    chunks.push(body)
    s.routes[
      "GET /v1/sessions/fern-session/transcript/line-4/body?key=message%3A%3Agarden&field=text&position=" +
        i
    ] = () => ({ status: 200, body })
  }
  return { row, chunks, field, text }
}

test("complete bodies use the generation of the text separately from the item revision", async (t) => {
  const s = await start(t)
  const { text } = extended(s)
  const id = (await s.info()).details.transcript
  const { log } = await s.read(id)
  assert.equal(log.rows[1].text, text)
  assert.equal(log.rows[1].detail, "work:fern-session:line-4:3")
  const result = await s.read(id + ":" + log.rows[1].detail)
  assert.equal(result.ok, true)
  assert.equal(result.steps[1].kind, "read")
  assert.ok(s.requests.every((req) => req.startsWith("GET ")))
})

test("verification covers the hidden suffix and the activity of a long entry", async (t) => {
  const s = await start(t)
  extended(s, "<codevisor-private>secret</codevisor-private>")
  const id = (await s.info()).details.transcript
  const reply = await s.read(id)
  assert.deepEqual(
    reply.log.rows.map((row) => row.position),
    [3, 5, 6]
  )
  assert.doesNotMatch(JSON.stringify(reply), /private|secret|line-4|aaaa/)
  assert.equal((await s.read(id + ":work:fern-session:line-4:3")).ok, false)
})

test("a malformed body never replaces a preview or hides a neighboring valid turn", async (t) => {
  const s = await start(t)
  const id = (await s.info()).details.transcript
  for (const change of [
    ({ chunks }) => {
      chunks[1].revision = 7
    },
    ({ chunks }) => {
      chunks[2].nextPosition = 3
    },
    ({ chunks }) => {
      chunks[1].position = 0
    },
    ({ chunks }) => {
      chunks[0].text = "b".repeat(8192)
    },
    ({ chunks }) => {
      chunks[2].text = chunks[2].text.slice(1)
    },
    ({ chunks }) => {
      chunks[2].audience = ["assistant"]
    },
    ({ field }) => {
      field.sizeBytes = 9999999999
    },
    ({ row }) => {
      row.textResource.itemId = "line-3"
    }
  ]) {
    change(extended(s))
    const reply = await s.read(id)
    assert.deepEqual(
      reply.log.rows.map((row) => row.position),
      [3, 5, 6]
    )
  }
})
