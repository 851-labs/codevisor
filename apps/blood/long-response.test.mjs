import assert from "node:assert/strict"
import { test } from "node:test"

import { botHistory } from "./bot-history.mjs"
import { archivedConversation, conversation } from "./conversation.mjs"
import { chat, createdAt, later, messageId, sessionId } from "./delivery-fixture.mjs"

const { session } = chat().detail
const archive = { ...session, isArchived: true, archivedAt: later }
const limit = 64 * 1024
const notice = "\n\n… (response truncated)"
const live = { streaming: true }
const app = {
  viewId: "chart",
  serverId: "reports",
  resourceUri: "ui://private/report",
  serverName: "Reports",
  toolName: "chart"
}

function answer(text, fields = {}) {
  return {
    id: messageId.toUpperCase(),
    sessionId,
    role: "assistant",
    phase: "final",
    messageId: "response",
    isGenerating: false,
    text,
    ...fields
  }
}

function snapshot({ id, role, messageId: key, text, isGenerating }) {
  return { id, role, messageId: key, text, isGenerating, createdAt }
}

function projectRevision(item, copy) {
  return read([item], { conversation: [snapshot(copy)] }).lines
}

function read(items, fields = {}) {
  return conversation(session, { session, items, ...fields }, live)
}

function archived(items, fields = {}) {
  return archivedConversation(archive, { session: archive, items, ...fields })
}

function wide(bytes) {
  return "界".repeat(Math.floor(bytes / 3)) + "a".repeat(bytes % 3)
}

test("session detail retains a completed 8193-byte response in both reader modes", () => {
  const { expected, detail } = chat()
  const text = "a".repeat(8193)
  detail.items[1].text = text
  detail.conversation[1].text = text
  const before = structuredClone(detail)

  for (const options of [undefined, live]) {
    const reply = conversation(expected, detail, options)
    assert.equal(reply.lines.length, 2)
    assert.deepEqual(reply.lines[1], { user: false, text, seconds: -1 })
    assert.equal(reply.truncated, undefined)
  }
  assert.deepEqual(detail, before)
})

test("complete inline answers use the server's UTF-16 limit independently of UTF-8 bytes", () => {
  for (const text of ["a".repeat(24_000), "🌱".repeat(12_000), wide(limit)]) {
    const item = answer(text, { phase: undefined })
    const resource = {
      itemId: item.id,
      entryKey: "message::response",
      fields: [{ name: "text", encoding: "text", sizeBytes: text.length * 2, pageCount: 3 }]
    }
    const reply = read([{ ...item, textResource: resource }])
    assert.equal(reply.lines[0].text, text)
    assert.equal(reply.truncated, undefined)
  }

  assert.deepEqual(read([answer("a".repeat(24_001))]).lines, [])
  const text = "🌱".repeat(2048) + "!"
  assert.deepEqual(read([answer("🌱".repeat(6000) + "!", { role: "user" })]).lines, [])
  assert.equal(read([answer(text, { phase: "commentary" })]).lines[0].text, text)
})

test("full user prompts require matching public inline text in live and archived chats", () => {
  const text = "🌱".repeat(6000)
  const item = answer(text, { role: "user", messageId, id: "prompt" })
  const field = { name: "text", encoding: "text", sizeBytes: text.length * 2 }
  const resource = { itemId: item.id, entryKey: "message::" + messageId, fields: [field] }
  item.textResource = resource
  const copy = snapshot(item)
  assert.equal(projectRevision(item, copy)[0].text, text)
  assert.equal(archived([item])[0].text, text)
  assert.equal(read([answer('"'.repeat(24_000), { role: "user" })]).lines[0].text.length, 24_000)

  for (const change of [
    { text: text + "!", textResource: undefined },
    { textResource: { ...resource, itemId: "other" } },
    { textResource: { ...resource, fields: [{ ...field, sizeBytes: field.sizeBytes + 2 }] } },
    { textResource: { ...resource, private: true } },
    { truncated: true },
    { sentByAgentId: "another" }
  ]) {
    const row = { ...item, ...change }
    assert.deepEqual(read([row]).lines, [])
    assert.deepEqual(archived([row]), [])
    assert.deepEqual(read([item], { conversation: [{ ...copy, ...change }] }).lines, [])
  }
})

test("clipping reserves the visible notice and never splits an extended grapheme", () => {
  const room = limit - Buffer.byteLength(notice)
  for (const [cluster, partial] of [
    ["界", "aa"],
    ["e\u0301", "e"],
    ["🇨🇦", "🇨"],
    ["👩🏾‍💻", "👩🏾"]
  ]) {
    const prefix = wide(room - Buffer.byteLength(partial))
    const item = answer(prefix + cluster + "x".repeat(40))
    const reply = read([item])
    const text = prefix + notice
    assert.equal(reply.truncated, true)
    assert.equal(reply.lines[0].text, text)
    assert.ok(Buffer.byteLength(reply.lines[0].text) <= limit)
    assert.deepEqual(archived([item]), [{ user: false, text, seconds: -1 }])
  }
})

test("the live tail reserves its bytes before older answers are clipped", () => {
  const previous = answer(wide(limit), { id: "previous" })
  const text = "🌱".repeat(2048)
  const stream = answer(text, { isGenerating: true })
  const reply = read([answer("old", { id: "old" }), previous, stream])

  assert.equal(reply.lines.length, 2)
  assert.deepEqual(reply.lines[1], {
    user: false,
    message: messageId,
    seconds: -1,
    streaming: true,
    text
  })
  assert.ok(reply.lines[0].text.endsWith(notice))
  const total = reply.lines.reduce((size, line) => size + Buffer.byteLength(line.text), 0)
  assert.ok(total <= limit && total >= limit - 2)
})

test("a long draft waits for both snapshots to settle on the same message", () => {
  const exact = "🌱".repeat(2048)
  const stream = answer(exact, { isGenerating: true })
  const growing = answer(exact + "!", { isGenerating: true })
  const done = answer(growing.text, {
    startedAt: createdAt,
    endedAt: later,
    hasDetails: true,
    revision: 7
  })
  assert.equal(projectRevision(stream, stream)[0].streaming, true)
  assert.deepEqual(projectRevision(growing, growing), [])
  assert.deepEqual(projectRevision(done, growing), [])
  assert.deepEqual(projectRevision(growing, done), [])
  assert.deepEqual(projectRevision(done, done), [
    {
      user: false,
      message: messageId,
      seconds: 60,
      text: growing.text,
      detail: "work:" + sessionId + ":" + done.id + ":7"
    }
  ])
  assert.deepEqual(projectRevision(stream, done), [])
  assert.deepEqual(archived([growing]), [])
})

test("streaming beyond 8 KiB needs a complete matching text revision and snapshot", () => {
  const text = "🌱".repeat(3072)
  const revision = 42
  const generation = 1
  const field = { name: "text", encoding: "text", sizeBytes: text.length * 2, revision, generation }
  const item = answer(text, {
    isGenerating: true,
    textRevision: revision,
    textGeneration: generation
  })
  item.textResource = { itemId: item.id, entryKey: "message::response", fields: [field] }
  const page = { conversation: [snapshot(item)] }
  assert.deepEqual(read([item], page).lines, [
    { user: false, text, seconds: -1, message: messageId, streaming: true }
  ])
  assert.deepEqual(read([item]).lines, [])
  for (const patch of [{ text: text + "!" }, { isGenerating: false }, { messageId: "elsewhere" }]) {
    assert.deepEqual(read([item], { conversation: [{ ...snapshot(item), ...patch }] }).lines, [])
  }
  for (const patch of [
    { textRevision: 43 },
    { textResource: null },
    { textGeneration: 2 },
    { phase: "commentary" }
  ]) {
    assert.deepEqual(read([{ ...item, ...patch }], page).lines, [])
  }
})

test("inconsistent snapshot text does not acquire live answer metadata", () => {
  const item = answer("to verify", { apps: [app] })
  assert.deepEqual(read([item], { conversation: [{ ...snapshot(item), text: "old" }] }).lines, [])
})

test("only fully available text from the matching resource revision is eligible", () => {
  const item = answer("🌱".repeat(2049), { textRevision: 17, textGeneration: 1 })
  const field = { name: "text", encoding: "text", sizeBytes: 8196, revision: 17, generation: 1 }
  const resource = { itemId: item.id, entryKey: "message::response", fields: [field] }
  function lines(patch) {
    return read([{ ...item, textResource: { ...resource, ...patch } }]).lines
  }

  assert.equal(lines({})[0].text, item.text)
  for (const patch of [
    { entryKey: "message::another" },
    { itemId: "another" },
    { entryKey: "thinking" },
    { fields: [field, { ...field, sizeBytes: 8198 }] },
    { fields: [{ ...field, sizeBytes: 8198 }] },
    { fields: [{ ...field, sizeBytes: 8192 }] },
    { fields: [{ ...field, generation: 2 }] },
    { fields: [{ ...field, revision: 16 }] },
    { fields: [{ ...field, hidden: true }] }
  ])
    assert.deepEqual(lines(patch), [])
})

test("neither a clean mirror nor a clean primary row overrides a private snapshot", () => {
  const item = answer("visible".repeat(1500))
  const copy = snapshot(item)
  for (const patch of [
    { id: "changed" },
    { sessionId: "elsewhere" },
    { messageId: "another" },
    { role: "user" },
    { phase: "analysis" },
    { text: item.text + " changed" },
    { text: item.text + "<codevisor-event>" },
    { metadata: { hidden: true } },
    { isGenerating: true }
  ]) {
    const fields = { conversation: [{ ...copy, ...patch }] }
    assert.deepEqual(read([item], fields).lines, [])
    assert.deepEqual(archived([item], fields), [])
  }
  assert.deepEqual(read([{ ...item, private: true }], { conversation: [copy] }).lines, [])
  assert.deepEqual(read([item], { conversation: [] }).lines, [])
  assert.deepEqual(read([item], { partial: true }).lines, [])
  const other = answer("earlier", { id: "earlier" })
  const conflict = { ...copy, visibility: "private" }
  assert.deepEqual(read([other, item], { conversation: [conflict, copy] }).lines, [])
  assert.deepEqual(read([other, item], { conversation: [snapshot(other), conflict] }).lines, [
    { user: false, text: "earlier", seconds: -1 }
  ])
})

test("the same speaker and privacy checks protect completed, archived and streaming rows", () => {
  const text = "visible".repeat(1500)
  for (const patch of [
    { phase: "analysis" },
    { channel: "analysis" },
    { phase: "commentary", messageId: null },
    { speaker: "system" },
    { origin: "event" },
    { sentByAgentId: "other" },
    { sentByAgentMachineId: "remote" },
    { attribution: {} },
    { compaction: "completed" },
    { private: true },
    { metadata: { isHidden: true } },
    { meta: { visibility: "private" } },
    { _meta: { audience: ["assistant"] } },
    { annotations: { audience: ["user"], hidden: true } },
    { isSnapshot: false },
    { partial: true },
    { truncated: true },
    { markdown: "<codevisor-event>" },
    { offset: 1 }
  ]) {
    const item = answer(text, { apps: [app], hasDetails: true, revision: 1, ...patch })
    assert.deepEqual(read([item]).lines, [])
    assert.deepEqual(archived([item]), [])
    assert.deepEqual(read([answer("draft", { ...patch, isGenerating: true })]).lines, [])
  }
})

test("a hidden suffix suppresses the answer, its cards and its quote target", () => {
  const prefix = wide(limit)
  const visible = answer("Earlier", { id: "earlier" })
  const quote =
    '<codevisor-quote role="assistant" message="' + messageId + '">Title</codevisor-quote>'
  const prompt = { role: "user", sessionId, text: quote, isGenerating: false }
  for (const suffix of [
    "<codevisor-event>secret",
    "&amp;lt; / CoDeViSoR-skills&gt;",
    "</codevisor-quote>",
    "&lt;codevis",
    "[label](<codevisor-event>)",
    "[<code](private)visor-event>",
    "<code**visor**-event>",
    "[note](private",
    "[note](private\\)suffix)",
    "[ref]: ./private",
    "\u0000",
    "\u202e",
    "\ud800"
  ]) {
    const item = answer(prefix + suffix, { apps: [app], hasDetails: true, revision: 4 })
    const reply = read([visible, item, prompt])
    assert.equal(reply.lines.length, 2, suffix)
    assert.equal(reply.lines[0].text, "Earlier")
    assert.deepEqual(reply.lines[1].quotes, [{ start: 0, end: 11, label: "Title" }])
    assert.deepEqual(archived([item]), [])
  }
})

test("quote binding uses only the visible part of a clipped response", () => {
  const ending = "x".repeat(81) + " omitted words"
  const item = answer(wide(limit) + ending)
  const quote = '<codevisor-quote role="assistant" message="' + messageId + '">'
  const prompt = {
    role: "user",
    sessionId,
    text: quote + ending + "</codevisor-quote>",
    isGenerating: false
  }
  const reply = read([item, prompt])
  const [mark] = reply.lines[1].quotes

  assert.ok(reply.lines[0].text.endsWith(notice))
  assert.equal(mark.source, messageId)
  assert.equal(mark.truncated, true)
  assert.equal(mark.excerpt, undefined)
  assert.equal(JSON.stringify(reply).includes("omitted words"), false)
})

test("archive and oversized Markdown reduce complete links to labels before any byte cut", () => {
  const lead = "a".repeat(8193) + "\nUse \\n for newlines."
  const apps = [app, { ...app, viewId: "other", hidden: true }]
  const item = answer(lead + " [notes](./private.md)", { apps })
  assert.equal(read([item]).lines[0].text, item.text)
  assert.deepEqual(archived([item]), [
    { user: false, text: lead + " notes", seconds: -1, apps: [{ title: "Reports", tool: "chart" }] }
  ])

  const text = wide(limit - 40) + "[notes](" + "private".repeat(20) + ")"
  const reply = read([answer(text)])
  assert.equal(reply.lines[0].text, wide(limit - 40) + "notes")
  assert.equal(reply.truncated, undefined)
  assert.equal(archived([answer(text)])[0].text, wide(limit - 40) + "notes")
})

test("only completed answers allow unrelated escapes alongside links", () => {
  const text = "Write \\n as shown in [notes](./private.md)"
  assert.deepEqual(read([answer(text, { isGenerating: true })]).lines, [])
  assert.equal(read([answer(text)]).lines[0].text, text)
})

test("a bot envelope cannot disclose raw assistant history through the chat reader", () => {
  const text = "a".repeat(8193)
  const item = answer(text)
  assert.deepEqual(read([item], { session: { ...session, isBot: true } }).lines, [])
  assert.deepEqual(read([{ ...item, sender: "bot" }]).lines, [])
  assert.deepEqual(archived([{ ...item, role: "bot" }]), [])

  const route = { id: "bot", session: sessionId, workspace: "w", project: "p", server: "local" }
  const message = { id: "reply", sessionId, sequence: 1, sender: "bot", text, createdAt }
  const history = (row) =>
    botHistory(route, { messages: [row], hasMore: false, working: false }, new Date(later))
  const delivered = history(message)
  assert.equal(delivered.lines[0].text, "a".repeat(8189) + "…")
  assert.equal(delivered.truncated, true)
  assert.throws(() => history({ ...message, text: text + "<codevisor-event>" }), /markup/)
})

test("escaped text and large public cards stay within the newline-framed reader limit", () => {
  const label = "界".repeat(256)
  const apps = Array.from({ length: 16 }, (_, index) => ({
    ...app,
    viewId: "view-" + index,
    serverName: label,
    toolName: label
  }))
  const items = Array.from({ length: 32 }, (_, index) =>
    answer(String(index), { id: "item-" + index, apps })
  )
  const last = '"'.repeat(24_000)
  items.at(-1).text = last

  const reply = read(items)
  const saved = { route: "archive:chat", ok: true, lines: archived(items) }
  for (const packet of [reply, saved]) {
    assert.equal(packet.lines.length, 32)
    assert.equal(packet.lines.at(-1).text, last)
    assert.equal(packet.lines.at(-1).apps.length, 16)
    assert.ok(Buffer.byteLength(JSON.stringify(packet) + "\n") < 1024 * 1024)
  }

  items[30].text = "[guide](./guide.md)"
  const linked = read(items)
  assert.equal(linked.truncated, true)
  assert.equal(linked.lines.at(-1).text, last)
  assert.ok(Buffer.byteLength(JSON.stringify(linked) + "\n") < 1024 * 1024)
})

test("public inline and fenced code preserves punctuation in every displayed answer", () => {
  const code = [
    "Use `handlers[i](event)` for callbacks.",
    "1. ~~~~py",
    "   if rows[0]:",
    "       handlers[key](TOKEN)",
    "   ~~~~~",
    "2. Review [notes](private.md)",
    "```js",
    "const counts = { [key]: 1, [symbol]: total }",
    "```"
  ].join("\n")
  const labels = code.replace("[notes](private.md)", "notes")
  for (const prefix of ["", "a".repeat(8193) + "\n", "b".repeat(16800) + "\n"]) {
    const item = answer(prefix + code)
    const text = read([item]).lines[0]?.text
    assert.equal(text === prefix + (prefix.length > 16384 ? labels : code), true)
    assert.equal(archived([item])[0]?.text === prefix + labels, true)
  }
  assert.equal(read([answer(code, { isGenerating: true })]).lines[0]?.text, labels)
})

test("a code example cannot disclose hidden destinations or internal tags elsewhere", () => {
  const source = "~~~py\nif rows[0]:\n    handlers[i](TOKEN)\n~~~\n"
  for (const marker of [
    "[ref]: ./private.md",
    "[ref]\n  : /private",
    "[broken](./private",
    "~~~\n[ref]: ./private\n~~~",
    "~~~\nif rows[id]: https://private.example.invalid\n~~~",
    "`[ref]: hidden`",
    "<code**visor**-event>",
    "[<code](private)visor-event>",
    "```md\n[link](private)\n```",
    "~~~\nif rows[0]:",
    "~~~\n<codevisor-quote>\n~~~",
    "~~~\n\u202e\n~~~"
  ]) {
    const text = source + marker
    assert.deepEqual(archived([answer(text)]), [], marker)
    assert.deepEqual(read([answer(text, { isGenerating: true })]).lines, [], marker)
  }
})
