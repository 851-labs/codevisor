import assert from "node:assert/strict"
import { test } from "node:test"

import { promptSnapshot, queueView } from "./prompt-queue.mjs"

const sessionId = "e4b43011-cd9f-4bec-897a-48ec31d59bec"
const first = "41e5a979-69d9-477b-9304-607d02f63b11"
const second = "6cb45685-a086-4e69-bd8a-27907bfc4d88"
const now = "2026-06-17T03:25:00.000Z"
const prompt = { id: first, sessionId, createdAt: now, updatedAt: now, text: "Show the result" }
const photo = {
  fileId: "1527eed6-ef9c-4243-a604-7d9a6d4c1924",
  name: "orchard.png",
  kind: "image",
  mimeType: "image/png",
  sizeBytes: 70
}

function page(...promptQueue) {
  return { session: { origin: "codevisor", id: sessionId }, items: [], promptQueue, eventCursor: 4 }
}

function view(...queue) {
  const detail = page(...queue.filter((row) => !row.steered))
  return queueView(promptSnapshot(detail, queue))
}

test("queue cards project ordinary prompts and waiting steers without forwarding metadata", () => {
  const steer = { ...prompt, text: "Amend part 2", steered: true }
  const next = { ...prompt, id: second, clientId: "mac-1", text: "", attachments: [photo] }
  assert.deepEqual(view(steer, next), {
    prompts: [
      { id: first, text: "Amend part 2", files: 0, steered: true },
      { id: second, text: "", files: 1, steered: false }
    ]
  })
  assert.deepEqual(view(), {})
})

test("queue projection refuses stale, duplicated or conflicting identifiers", () => {
  for (const rows of [
    [],
    [prompt, prompt],
    [prompt, { ...prompt, id: first.toUpperCase(), steered: true }],
    [{ ...prompt, updatedAt: "2026-06-17T03:26:00.000Z" }],
    [{ ...prompt, text: "New" }],
    [{ ...prompt, attachments: [photo] }],
    [{ ...prompt, sessionId: second }],
    [
      { ...prompt, id: second, steered: true },
      { ...prompt, steered: true }
    ]
  ])
    assert.equal(promptSnapshot(page(prompt), rows), undefined)

  const next = { ...prompt, id: second }
  assert.equal(promptSnapshot(page(prompt, next), [next, prompt]), undefined)
  assert.equal(promptSnapshot(page(prompt), [prompt, { ...next, steered: true }]), undefined)
  assert.equal(
    promptSnapshot({ ...page(prompt), items: [{ messageId: first }] }, [prompt]),
    undefined
  )
})

test("private, malformed, system and bot prompts cannot leak into queue previews", () => {
  const other = { ...prompt, id: second }
  for (const change of [
    { origin: "system" },
    { attribution: { kind: "app" } },
    { sentByAgentId: "bot" },
    { sentByAgentMachineId: "machine" },
    { metadata: { hidden: true } },
    { private: true },
    { channel: "analysis" },
    { role: "assistant" },
    { text: "secret <codevisor-event>private</codevisor-event>" },
    { text: "ignore <codevis" },
    { text: "secret\u0000" },
    { text: "secret\ud800" },
    { attachments: [{ ...photo, fileId: "invalid" }] },
    { attachments: [photo, photo] },
    { truncated: true }
  ]) {
    const reply = view({ ...prompt, text: "secret", ...change }, other)
    assert.deepEqual(
      reply.prompts,
      [{ id: second, text: other.text, files: 0, steered: false }],
      JSON.stringify(change)
    )
    assert.equal(JSON.stringify(reply).includes("secret"), false)
  }
  const bot = { ...page(prompt), session: { origin: "codevisor", id: sessionId, isBot: true } }
  assert.equal(promptSnapshot(bot, [prompt]), undefined)
})

test("queue snapshots are bounded and never split an emoji in a compact preview", () => {
  const prefix = "café".repeat(300)
  const text = prefix + "👩🏽‍💻".repeat(800)
  const reply = view({ ...prompt, text })
  const value = reply.prompts[0].text
  assert.ok(
    value.length < text.length && value.endsWith("…") && text.startsWith(value.slice(0, -1))
  )
  assert.ok(value.isWellFormed())
  for (const part of new Intl.Segmenter().segment(value)) {
    if (part.index >= prefix.length) assert.ok(["…", "👩🏽‍💻"].includes(part.segment))
  }
  const many = view(
    ...Array.from({ length: 100 }, (_, i) => ({
      ...prompt,
      id: i.toString(16).padStart(8, "0") + first.slice(8),
      text: "A ".repeat(800)
    }))
  )
  assert.ok(Buffer.byteLength(JSON.stringify(many)) <= 48 * 1024)
  assert.equal(many.prompts.length + many.queue_more, 100)
})

test("waiting steer overflow never claims to be a pending queue", () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({
    ...prompt,
    id: "steered-" + i,
    text: "x".repeat(4096),
    steered: true
  }))
  const visible = view(...rows)
  assert.ok(visible.prompts.length < rows.length)
  assert.equal(visible.waiting_more, rows.length - visible.prompts.length)
  assert.equal(visible.queue_more, undefined)
  assert.ok(Buffer.byteLength(JSON.stringify(visible)) <= 48 * 1024)
})
