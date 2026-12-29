import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }
const root = "sessions/" + sessionId
const transcript = "GET /v1/" + root + "/transcript?limit=16&before="
const earlier = (before) => "history:" + sessionId + ":" + before

async function connect(t, mode = "read-only", options = {}) {
  const server = await historyServer(t, options)
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  return { ...server, client }
}

for (const mode of ["interactive", "read-only"]) {
  test(
    mode + " pages backward through 54 messages without reissuing chat actions",
    posix,
    async (t) => {
      const { client, items, requests } = await connect(t, mode)
      const page = await client.open(sessionId)
      assert.equal(page.before, "46")
      assert.ok(page.history_key)
      assert.equal(page.history_first, 46)
      assert.equal(page.lines.length, 8)
      if (mode === "interactive") assert.ok(page.ticket)
      else assert.ok(!page.ticket)
      const lines = [...page.lines]
      let cursor = page.before
      for (const first of [30, 14, 0]) {
        const result = await client.open(earlier(cursor))
        assert.equal(result.route, sessionId)
        assert.ok(result.ok)
        assert.equal(result.history_key, page.history_key)
        assert.equal(result.history_request, cursor)
        assert.equal(result.history_first, first)
        assert.equal(result.before, first ? String(first) : "")
        assert.ok(result.cursor >= page.cursor)
        for (const key of [
          "ticket",
          "queue_action",
          "confirmed",
          "question",
          "following",
          "stop_ticket",
          "queue_ticket",
          "model",
          "parameter"
        ])
          assert.equal(Object.hasOwn(result, key), false, key)
        lines.unshift(...result.lines)
        cursor = result.before
      }
      assert.deepEqual(
        lines.map((row) => row.position),
        items.map((item) => item.sequence)
      )
      assert.deepEqual(
        lines.map((row) => row.text),
        items.map((item) => item.text)
      )
      assert.deepEqual(
        requests.filter((x) => x.startsWith(transcript)),
        ["46", "30", "14"].map((x) => transcript + x)
      )
      assert.ok(requests.every((x) => x.startsWith("GET ")))
    }
  )
}

test("history reads require a boundary from this chat and this reader", posix, async (t) => {
  const { client, requests } = await connect(t)
  await assert.rejects(client.open(earlier(46)))
  const page = await client.open(sessionId)
  for (const before of [30, 47, 45, 99, "00046", "-1", "x", 0])
    await assert.rejects(client.open(earlier(before)))
  assert.deepEqual(
    requests.filter((x) => x.startsWith(transcript)),
    []
  )
  const result = await client.open(earlier(page.before))
  assert.equal(result.before, "30")
})

test(
  "ordinary refresh accepts overlapping tail changes and resets on disjoint history",
  posix,
  async (t) => {
    const { client, refresh, requests } = await connect(t, "interactive")
    const page = await client.open(sessionId)
    const batch = await client.open(earlier(page.before))
    refresh(2)
    const next = await client.open(sessionId)
    assert.equal(next.history_key, page.history_key)
    assert.equal(next.history_first, 48)
    assert.equal(next.lines.at(-1).text, "Message 56")
    assert.ok(next.ticket)
    const past = await client.open(earlier(batch.before))
    assert.equal(past.history_key, page.history_key)
    refresh(10)
    const reset = await client.open(sessionId)
    assert.notEqual(reset.history_key, page.history_key)
    await assert.rejects(client.open(earlier(past.before)))
    assert.deepEqual(
      requests.filter((x) => x.startsWith(transcript)),
      [transcript + "46", transcript + "30"]
    )
  }
)

test(
  "older disclosure protects the latest answer against mixed-session or stale transcript pages",
  posix,
  async (t) => {
    const { client, items, detail, routes } = await connect(t)
    const page = await client.open(sessionId)
    const base = {
      items: items.slice(30, 46),
      eventCursor: detail.eventCursor,
      hasMore: true,
      nextBefore: "30",
      nextAfter: "after:45",
      hasNewer: true
    }
    for (const change of [
      { eventCursor: detail.eventCursor - 1 },
      { hasNewer: false },
      { nextBefore: "31" },
      { hasMore: false },
      { items: [...base.items, { ...items[46] }] },
      { items: base.items.toReversed() },
      { items: [{ ...items[30], sessionId: "other" }] },
      { items: [items[30], { ...items[45], id: items[30].id }] },
      { items: [items[30], { ...items[45], id: items[50].id }] },
      { items: [items[30], { ...items[45], id: "" }] },
      { items: [items[30], { ...items[45], isGenerating: "working" }] }
    ]) {
      routes[transcript + page.before] = () => ({ body: { ...base, ...change }, status: 200 })
      await assert.rejects(client.open(earlier(page.before)))
    }
    delete routes[transcript + page.before]
    assert.equal((await client.open(earlier(page.before))).before, "30")
  }
)

test("older pages recheck their current owner after the transcript arrives", posix, async (t) => {
  const { client, detail, routes } = await connect(t)
  const tail = await client.open(sessionId)
  const key = transcript + tail.before
  const produce = routes[key]
  const session = { ...detail.session }
  for (const field of ["workspaceId", "agentSessionId", "harnessId", "checkoutId", "cwd"]) {
    routes[key] = (...args) => {
      const result = produce(...args)
      detail.session = { ...session, [field]: "changed" }
      return result
    }
    await assert.rejects(client.open(earlier(tail.before)), undefined, field)
    detail.session = { ...session }
  }
  delete routes[key]
  const page = await client.open(earlier(tail.before))
  assert.equal(page.lines.length, 16)
})

test(
  "an earlier transcript cannot substitute session ownership or a conversation mirror",
  posix,
  async (t) => {
    const { client, detail, routes } = await connect(t)
    const tail = await client.open(sessionId)
    const key = transcript + tail.before
    const produce = routes[key]
    for (const patch of [
      { session: { ...detail.session, id: "foreign" } },
      { conversation: detail.conversation }
    ]) {
      routes[key] = (...args) => {
        const response = produce(...args)
        return { ...response, body: { ...response.body, ...patch } }
      }
      await assert.rejects(client.open(earlier(tail.before)))
    }
  }
)

test(
  "hidden-only earlier pages advance the raw boundary without exposing any content",
  posix,
  async (t) => {
    const { client, items } = await connect(t)
    for (const item of items.slice(30, 46)) item.audience = ["assistant"]
    items[27].phase = "analysis"
    const tail = await client.open(sessionId)
    const blank = await client.open(earlier(tail.before))
    assert.deepEqual(blank.lines, [])
    assert.equal(blank.before, "30")
    assert.ok(!JSON.stringify(blank).includes("Message 31"))
    const past = await client.open(earlier(blank.before))
    assert.equal(past.before, "14")
    assert.equal(past.lines.length, 15)
    assert.equal(
      past.lines.some((line) => line.position === 27),
      false
    )
  }
)

test(
  "the UTF-8 byte budget splits an older page between messages and resumes without gaps",
  posix,
  async (t) => {
    const { client, items } = await connect(t)
    for (const item of items.slice(30, 46)) {
      if (item.role !== "assistant") continue
      item.text = "漢".repeat(8000)
      item.textResource.fields[0].sizeBytes = item.text.length * 2
    }
    const tail = await client.open(sessionId)
    let cursor = tail.before
    const rows = []
    let batches = 0
    while (cursor) {
      const page = await client.open(earlier(cursor))
      assert.ok(!page.truncated)
      assert.ok(Buffer.byteLength(JSON.stringify(page)) < 1024 * 1024)
      assert.ok(Number(page.before) < Number(cursor))
      assert.ok(page.lines.reduce((n, l) => n + Buffer.byteLength(l.text), 0) <= 65536)
      cursor = page.before
      batches++
      rows.unshift(...page.lines)
    }
    assert.ok(batches > 3)
    assert.deepEqual(
      rows.map((line) => line.text),
      items.slice(0, 46).map((item) => item.text)
    )
  }
)

test(
  "an older attachment resolves exactly its original turn and revision across refresh",
  posix,
  async (t) => {
    const { client, routes, items, requests, refresh } = await connect(t)
    const bytes = Buffer.from(
      "47494638396101000100800000ffffff0000002c00000000010001000002024401003b",
      "hex"
    )
    const photo = {
      ...attachments[0],
      mimeType: "image/gif",
      name: "pixel.gif",
      sizeBytes: bytes.length
    }
    const download = "GET /v1/files/" + photo.fileId
    routes[download] = () => ({
      status: 200,
      bytes,
      headers: { "Content-Type": photo.mimeType, "Content-Length": String(photo.sizeBytes) }
    })
    items[48].attachments = [photo]
    items[36].attachments = [photo]
    refresh()
    const tail = await client.open(sessionId)
    const held = tail.lines[2].files[0].preview
    const page = await client.open(earlier(tail.before))
    const before = page.lines[6].files[0].preview
    assert.ok(before && held && before !== held)
    assert.deepEqual(await client.original(held), bytes)
    assert.deepEqual(await client.original(before), bytes)
    refresh(2)
    const next = await client.open(sessionId)
    assert.equal(next.lines[0].files[0].preview, held)
    assert.deepEqual(await client.original(before), bytes)
    assert.equal(
      requests.filter((key) => key === "GET /v1/" + root + "/transcript?limit=1&before=37").length,
      2
    )
    items[36].revision++
    await assert.rejects(client.original(before))
    assert.equal(requests.filter((key) => key === download).length, 3)
    assert.deepEqual(await client.original(held), bytes)
  }
)

function replaceText(item, text) {
  item.text = text
  item.textResource.fields[0].sizeBytes = text.length * 2
}

test(
  "a complete small server window can still require paging under the wire byte budget",
  posix,
  async (t) => {
    const { client, items, refresh } = await connect(t, "read-only", { count: 4 })
    replaceText(items[1], "夜".repeat(11800))
    replaceText(items[3], "朝".repeat(11800))
    refresh()
    const page = await client.open(sessionId)
    assert.equal(page.before, "2")
    assert.equal(page.lines.length, 2)
    const prior = await client.open(earlier(page.before))
    assert.equal(prior.before, "")
    assert.deepEqual(
      [...prior.lines, ...page.lines].map((x) => x.text),
      items.map((item) => item.text)
    )
  }
)

test("a locally trimmed refresh cannot bridge a gap using discarded overlap", posix, async (t) => {
  const { client, items, refresh } = await connect(t)
  const start = await client.open(sessionId)
  await client.open(earlier(start.before))
  refresh(2)
  replaceText(items[54], "目".repeat(2300))
  replaceText(items[55], "星".repeat(20000))
  refresh()
  const tail = await client.open(sessionId)
  assert.equal(tail.before, "55")
  assert.notEqual(tail.history_key, start.history_key)
  const page = await client.open(earlier(tail.before))
  assert.equal(page.lines.at(-1).text, items[54].text)
})

test(
  "migrated text rows and a historical generating item do not block surrounding messages",
  posix,
  async (t) => {
    const { client, items, refresh } = await connect(t)
    for (const [i, id] of [
      [53, "legacy-assistant"],
      [42, "legacy-user"],
      [43, "Legacy-Assistant"]
    ]) {
      items[i].id = id
      items[i].textResource.itemId = id
    }
    const removed = items[37]
    removed.isGenerating = true
    delete removed.endedAt
    delete removed.stopReason
    refresh()
    const current = await client.open(sessionId)
    assert.equal(current.before, "46")
    assert.equal(current.lines.at(-1).text, "Message 54")
    assert.equal(current.lines.at(-1).message, undefined)
    const previous = await client.open(earlier(current.before))
    assert.equal(previous.before, "30")
    assert.equal(previous.lines.length, 15)
    assert.equal(previous.lines.find((line) => line.position === 42).message, undefined)
    assert.equal(previous.lines.find((line) => line.position === 43).text, "Message 44")
    assert.ok(!previous.lines.some((line) => line.position === 37 || line.streaming))
    assert.equal((await client.open(earlier(previous.before))).history_first, 14)
  }
)

test(
  "a short conversation keeps its identity when the first two messages leave session detail",
  posix,
  async (t) => {
    const { client, items, requests, refresh } = await connect(t, "interactive", { count: 8 })
    const initial = await client.open(sessionId)
    assert.ok(initial.history_key)
    assert.equal(initial.before, "")
    assert.equal(initial.history_first, 0)
    assert.equal(initial.history_last, 7)
    assert.deepEqual(
      initial.lines.map((line) => line.position),
      items.map((row) => row.sequence)
    )
    assert.ok(!requests.some((path) => path.startsWith(transcript)))
    refresh(2)
    const latest = await client.open(sessionId)
    assert.equal(latest.history_key, initial.history_key)
    assert.equal(latest.history_first, 2)
    assert.equal(latest.history_last, 9)
    assert.equal(latest.before, "2")
    assert.ok(!requests.some((path) => path.startsWith(transcript)))
    const old = await client.open(earlier(latest.before))
    assert.equal(old.history_key, latest.history_key)
    assert.equal(old.history_last, 1)
    assert.deepEqual(old.lines, initial.lines.slice(0, 2))
    assert.equal(old.before, "")
  }
)

test(
  "a delayed tail cannot replace loaded history or offer actions and the next current page recovers",
  posix,
  async (t) => {
    const { client, detail, pages, refresh } = await connect(t, "interactive")
    const stale = structuredClone(detail)
    const path = "/v1/sessions/" + sessionId
    const initial = await client.open(sessionId)
    refresh(2)
    const latest = await client.open(sessionId)
    assert.equal(initial.history_key, latest.history_key)
    pages.set(path, stale)
    assert.deepEqual(await client.open(sessionId), {
      route: sessionId,
      ok: false,
      history_floor: latest.cursor
    })
    pages.set(path, detail)
    const current = await client.open(sessionId)
    assert.ok(current.ticket)
    assert.equal(current.history_key, latest.history_key)
    assert.equal((await client.open(earlier(current.before))).history_last, 47)
  }
)
