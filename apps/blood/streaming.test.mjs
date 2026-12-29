import assert from "node:assert/strict"
import { test } from "node:test"

import { archivedConversation, conversation } from "./conversation.mjs"

const session = {
  id: "main",
  serverId: "server",
  projectId: "project",
  workspaceId: "workspace",
  createdAt: "2026-10-26T07:33:20Z"
}
const answer = {
  sessionId: session.id,
  id: "79E4D51C-FFC4-499E-AA84-7C76A899D81E",
  role: "assistant",
  messageId: "msg-final",
  phase: "final",
  isGenerating: true,
  text: "The fix is complete."
}
const line = {
  user: false,
  text: "The fix is complete.",
  seconds: -1,
  message: "79e4d51c-ffc4-499e-aa84-7c76a899d81e",
  streaming: true
}
const app = {
  viewId: "view",
  serverId: "garden",
  resourceUri: "ui://private/chart",
  serverName: "Garden",
  toolName: "rainfall"
}

function live(...items) {
  return conversation(session, { session, items }, { streaming: true }).lines
}

test("only an explicit live opt-in reveals a generating final answer", () => {
  const items = [answer]
  const page = { session, items }
  for (const options of [undefined, {}, { streaming: false }, { streaming: "true" }]) {
    assert.deepEqual(conversation(session, page, options).lines, [])
  }
  assert.deepEqual(live(answer), [line])

  const archive = { ...session, isArchived: true, archivedAt: "later", agentSessionId: "agent" }
  const archived = { session: archive, items }
  assert.deepEqual(archivedConversation(archive, archived), [])
  assert.throws(() => conversation(session, archived, { streaming: true }), /identity changed/)
  assert.throws(() => live({ ...answer, sessionId: "other" }), /identity changed/)
})

test("the same item gains links, elapsed time, apps and work only after settling", () => {
  const item = {
    ...answer,
    text: "See [notes](./private.md) and ![chart](https://private.invalid/chart).",
    messageId: "21acc3e0-2d04-4d40-b245-b0900ccd3ada",
    startedAt: "2026-10-26T07:33:20Z",
    endedAt: "2026-10-26T07:33:27Z",
    hasDetails: true,
    revision: 4,
    apps: [app],
    attachments: [{ name: "private.png", fileId: "private" }],
    quotes: [{ label: "private" }],
    links: [{ href: "private" }],
    planDocument: "private"
  }
  assert.deepEqual(live(item), [{ ...line, text: "See notes and chart." }])
  assert.deepEqual(live({ ...item, isGenerating: false }), [
    {
      user: false,
      text: item.text,
      seconds: 7,
      message: line.message,
      detail: "work:main:" + answer.id + ":4",
      apps: [{ title: "Garden", tool: "rainfall" }]
    }
  ])
})

test("only the active turn can stream, even when a newer turn has no visible answer", () => {
  const stale = { ...answer, id: "21acc3e0-2d04-4d40-b245-b0900ccd3ada", text: "Old draft" }
  const prompt = { sessionId: session.id, role: "user", text: "Check", isGenerating: false }
  const question = { user: true, text: "Check", seconds: -1 }
  assert.deepEqual(live(prompt, stale, answer), [question, line])
  assert.deepEqual(live(stale, prompt), [question])
  assert.deepEqual(live(stale, { ...answer, phase: undefined }), [])
  assert.deepEqual(live(stale, { ...answer, isGenerating: false, phase: undefined }), [
    { user: false, text: answer.text, seconds: -1, message: line.message }
  ])
})

test("a stream requires explicit finality, assistant provenance, visible text and an item UUID", () => {
  for (const patch of [
    { phase: undefined },
    { phase: null },
    { phase: "commentary" },
    { phase: "analysis" },
    { isGenerating: undefined },
    { isGenerating: "true" },
    { role: "user" },
    { role: "tool" },
    { id: "msg-final", messageId: answer.id },
    { id: "-".repeat(36) },
    { origin: "event" },
    { origin: "fork" },
    { sentByAgentId: "agent" },
    { sentByAgentMachineId: "machine" },
    { attribution: {} },
    { compaction: "started" },
    { text: null },
    { text: "  \n", apps: [app] }
  ]) {
    assert.deepEqual(live({ ...answer, ...patch }), [], JSON.stringify(patch))
  }
})

test("a streamed text resource must belong to this item and fit inline in UTF-16", () => {
  const field = { name: "text", encoding: "text", sizeBytes: 6 }
  const resource = { itemId: answer.id, entryKey: "message::msg-final", fields: [field] }
  const item = { ...answer, text: "A🌿", textResource: resource }
  assert.deepEqual(live(item), [{ ...line, text: "A🌿" }])

  for (const patch of [
    { itemId: "other" },
    { entryKey: "thinking" },
    { entryKey: ["message::msg-final"] },
    { fields: {} },
    { fields: [null] },
    { fields: [] },
    { fields: [{ ...field, encoding: "json" }] },
    { fields: [{ ...field, name: "plan" }] },
    { fields: [{ ...field, sizeBytes: 5 }] },
    { fields: [{ ...field, sizeBytes: 8 }] }
  ]) {
    assert.deepEqual(live({ ...item, textResource: { ...resource, ...patch } }), [])
  }
})

test("no prefix of a raw or escaped hidden tag appears between chunks", () => {
  for (const tag of ["<codevisor-quote", "</CODEVISOR-event", "&amp;lt; / Codevisor-skills"]) {
    for (let end = 1; end <= tag.length; end++) {
      const text = "Answer " + tag.slice(0, end)
      assert.deepEqual(live({ ...answer, text }), [], text)
    }
  }
  for (const text of [
    "See [notes](./private",
    "[<code](private)visor-event>",
    "[notes](<codevisor-quote>)",
    'Before <codevisor-quote role="user" message="A1">private</codevisor-quote>'
  ]) {
    assert.deepEqual(live({ ...answer, text }), [], text)
  }
  const text = "a < b && c > d <T>"
  assert.deepEqual(live({ ...answer, text }), [{ ...line, text }])
})

test("a live answer shares the newest 32 items and the UTF-8 page and message limits", () => {
  const history = Array.from({ length: 32 }, (_, index) => ({
    sessionId: session.id,
    role: "assistant",
    isGenerating: false,
    text: String(index)
  }))
  const page = live(...history, answer)
  assert.equal(page.length, 32)
  assert.equal(page[0].text, "1")
  assert.deepEqual(page.at(-1), line)

  const full = history.slice(0, 8).map((item) => ({ ...item, text: item.text.repeat(8192) }))
  const text = "🌿".repeat(2048)
  const bounded = live(...full, { ...answer, text })
  assert.equal(bounded.length, 8)
  assert.equal(bounded[0].text, "1".repeat(8192))
  assert.deepEqual(bounded.at(-1), { ...line, text })
  assert.deepEqual(live({ ...answer, text: text + "!" }), [])
})

test("a partial transcript cannot anchor a streaming tail", () => {
  const options = { streaming: true }
  const partial = { session, items: [answer], hasNewer: true }
  assert.deepEqual(conversation(session, partial, options).lines, [])
})

test("a repeated item cannot anchor a streaming tail", () => {
  const settled = { ...answer, isGenerating: false, id: line.message, text: "Seen" }
  assert.deepEqual(live(settled, answer), live(settled))
  assert.deepEqual(live(answer, answer), [])
})

test("a turn ending on a tool call may use the server's settled commentary fallback", () => {
  const item = { ...answer, phase: "commentary", text: "Setting that up now." }
  assert.deepEqual(live(item), [])
  const settled = { ...item, isGenerating: false }
  const display = { user: false, seconds: -1, text: item.text, message: line.message }
  assert.deepEqual(live(settled), [display])
  assert.deepEqual(conversation(session, { session, items: [settled] }).lines, [display])
  for (const patch of [
    { role: "user" },
    { phase: "analysis" },
    { origin: "event" },
    { messageId: null }
  ]) {
    assert.deepEqual(live({ ...settled, ...patch }), [])
  }
})

test("streaming omits ambiguous link destinations and interrupted internal tags", () => {
  for (const text of [
    "[note][ref]\n\n[ref]: ./file.md",
    "[note](./path\\)file.md)",
    "[ref]:\n  <private>"
  ]) {
    assert.deepEqual(live({ ...answer, text }), [], text)
  }
  for (const text of ["Hi <codevi", "Hi </Codevisor", "Hi &lt;codevis", "Hi &amp;lt; / codevis"]) {
    assert.deepEqual(live({ ...answer, isGenerating: false, text }), [], text)
  }
  for (const text of ["code", "x < c", "foo &", "a <code>"]) {
    assert.equal(live({ ...answer, isGenerating: false, text })[0].text, text)
  }
})

test("a formatted streaming label never reveals even a partial file destination", () => {
  for (const title of ["`Plant.md`", "**Checklist**", "read `Plan` here"]) {
    const start = "Open [" + title + "]("
    const destination = "internal/secret.md#L27"
    for (let i = 0; i <= destination.length; i++) {
      const text = start + destination.slice(0, i)
      assert.deepEqual(live({ ...answer, text }), [], text)
    }
    const text = start + destination + ") now"
    assert.deepEqual(live({ ...answer, text }), [{ ...line, text: "Open " + title + " now" }])
  }
})
