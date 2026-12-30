import assert from "node:assert/strict"
import { test } from "node:test"

import { messageMedia } from "./media-message.mjs"
import { attachments } from "./prompt-fixture.mjs"

const [image, notes] = attachments
const video = {
  fileId: "ed9000f4-c122-4f42-94c3-b388f7bf0cc5",
  kind: "file",
  name: "capture.mov",
  mimeType: "video/quicktime",
  sizeBytes: 412000
}
const createdAt = "2026-04-26T10:30:00.000Z"
const endedAt = "2026-04-26T10:30:07.000Z"
const prompt = {
  id: "bd061eb4-0aca-4a2c-b8c0-65dbe79aa836",
  sessionId: "faa130dd-2ac7-417c-aa4b-cc8da171d474",
  sequence: 0,
  revision: 1,
  role: "user",
  messageId: "a499b038-b061-49fe-8aee-937c49cc3f2e",
  text: "Review the recording",
  isGenerating: false,
  hasDetails: false,
  createdAt,
  updatedAt: createdAt,
  attachments: [notes, video, image]
}
const reply = {
  id: "0194c307-d1c2-404a-8c89-b017be151caa",
  sessionId: prompt.sessionId,
  role: "assistant",
  sequence: 1,
  revision: 6,
  isGenerating: false,
  hasDetails: true,
  createdAt,
  updatedAt: endedAt,
  startedAt: createdAt,
  endedAt,
  turnId: "turn-2",
  stopReason: "end_turn",
  text: "",
  attachments: [image]
}

test("a completed assistant image and a regular upload can share a Media row source", () => {
  const generated = { ...image, fileId: "generated-" + "def430ac".repeat(8) }
  const item = { ...reply, attachments: [generated, image] }
  for (const file of item.attachments) {
    assert.equal(messageMedia(item, source(item, file), conversation(item)), true)
    const forged = { ...file, name: "other.png" }
    assert.equal(messageMedia(item, source(item, forged), conversation(item)), false)
  }
  const invalid = { ...prompt, attachments: [generated] }
  assert.equal(messageMedia(invalid, source(invalid, generated), conversation(invalid)), false)
})

function source(item, attachment = image) {
  return {
    source: "message",
    attachment: { ...attachment },
    sessionId: item.sessionId,
    itemId: item.id,
    createdAt: item.createdAt
  }
}

function conversation(item) {
  const { id, role, messageId, text, isGenerating } = item
  const copy = {
    id,
    role,
    messageId,
    text,
    createdAt: item.createdAt,
    isGenerating,
    attachments: item.attachments
  }
  return JSON.parse(JSON.stringify(copy))
}

function withText(item, messageId, text) {
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: text.length * 2,
    pageCount: 1,
    revision: 12,
    generation: 1
  }
  const textResource = { itemId: item.id, entryKey: "message::" + messageId, fields: [field] }
  return { ...item, messageId, text, textResource }
}

const answer = {
  ...withText(reply, "msg_7", "Here’s the result 🎬"),
  phase: "final",
  textRevision: 12,
  textGeneration: 1,
  textPosition: 8
}

test("matches media among mixed user attachments using the chat item's creation time", () => {
  const user = withText(prompt, prompt.messageId, prompt.text)
  const movie = { ...source(user, video), durationSeconds: 4.3 }
  assert.equal(messageMedia(user, movie, conversation(user)), true)
  assert.equal(messageMedia(user, source(user)), true)
  assert.equal(messageMedia(user, { ...movie, createdAt: "2026-04-26T10:29:59.000Z" }), false)
})

test("accepts a completed assistant image without text and a final answer with a text resource", () => {
  assert.equal(messageMedia(reply, source(reply)), true)
  assert.equal(messageMedia(reply, source(reply), conversation(reply)), true)
  assert.equal(messageMedia(answer, source(answer), conversation(answer)), true)
  assert.equal(messageMedia(answer, { ...source(answer), createdAt: endedAt }), false)
  const fallback = {
    ...answer,
    messageId: "text:11",
    textResource: { ...answer.textResource, entryKey: "text:11" }
  }
  assert.equal(messageMedia(fallback, source(fallback)), true)
})

test("accepts a directly appended assistant message without turn events", () => {
  const item = { ...prompt, role: "assistant", attachments: [video] }
  assert.equal(messageMedia(item, source(item, video), conversation(item)), true)
  for (const change of [{ turnId: "turn" }, { stopReason: "end_turn" }]) {
    assert.equal(messageMedia({ ...item, ...change }, source(item, video)), false)
  }
})

test("requires the message source and the exact transcript identity, independent of messageId", () => {
  const media = source(prompt)
  for (const change of [
    { source: "tool" },
    { source: undefined },
    { itemId: prompt.messageId },
    { itemId: prompt.id.toUpperCase() },
    { sessionId: reply.id },
    { createdAt: undefined },
    { durationSeconds: 1 },
    { private: true },
    { attachment: undefined }
  ]) {
    assert.equal(messageMedia(prompt, { ...media, ...change }), false, JSON.stringify(change))
  }
  for (const change of [
    { id: "" },
    { createdAt: "2026-02-30T10:29:59.000Z" },
    { updatedAt: "2026-04-25T10:30:00.000Z" },
    { sequence: -1 },
    { revision: 1.2 },
    { hasDetails: undefined },
    { messageId: " " },
    { role: "system" },
    { text: null }
  ]) {
    const item = { ...prompt, ...change }
    assert.equal(messageMedia(item, source(item)), false, JSON.stringify(change))
  }
})

test("rejects private, nested, agent-attributed and incomplete messages even with matching copies", () => {
  for (const change of [
    { visibility: "private" },
    { audience: ["assistant"] },
    { channel: "analysis" },
    { isVisible: false },
    { metadata: { isRedacted: true } },
    { _meta: { codevisorSubagent: {} } },
    { meta: { private: true } },
    { parentToolCallId: "child" },
    { origin: "event" },
    { origin: "fork" },
    { initiatedBy: "agent" },
    { attribution: { agentId: "agent" } },
    { sentByAgentId: "agent" },
    { sentByAgentMachineId: "machine" },
    { compaction: "completed" },
    { isSnapshot: false },
    { truncated: true },
    { partial: true },
    { text: "<codevis" },
    { text: "&lt;codevisor-internal>" }
  ]) {
    const item = { ...prompt, ...change }
    assert.equal(
      messageMedia(item, source(item), conversation(item)),
      false,
      JSON.stringify(change)
    )
  }
})

test("rejects unsettled, failed or contradictory turn state", () => {
  for (const change of [
    { isGenerating: undefined },
    { isGenerating: true },
    { status: "streaming" },
    { phase: "commentary" },
    { stopReason: "cancelled" },
    { stopKind: "harnessFailed" },
    { stopDetail: "failed" },
    { retryable: true },
    { endedAt: undefined },
    { endedAt: "2026-04-25T09:00:00.000Z" },
    { startedAt: "2026-04-26T10:30:08.000Z" }
  ]) {
    assert.equal(
      messageMedia({ ...answer, ...change }, source(answer)),
      false,
      JSON.stringify(change)
    )
  }
})

test("requires a complete top-level text resource for this item and message", () => {
  const resource = answer.textResource
  const [field] = resource.fields
  for (const change of [
    { itemId: prompt.id },
    { entryKey: "message:tool:msg_7" },
    { entryKey: "message::msg_8" },
    { fields: [field, field] },
    { fields: [{ ...field, private: true }] },
    { fields: [{ ...field, sizeBytes: field.sizeBytes + 2 }] },
    { fields: [{ ...field, revision: 11 }] },
    { fields: [{ ...field, generation: 2 }] }
  ]) {
    const item = { ...answer, textResource: { ...resource, ...change } }
    assert.equal(messageMedia(item, source(item)), false, JSON.stringify(change))
  }
})

test("compares every file field and rejects invalid metadata even when both sides agree", () => {
  for (const change of [
    { fileId: video.fileId },
    { kind: "file" },
    { mimeType: "image/jpeg" },
    { name: "Diagram.png" },
    { sizeBytes: image.sizeBytes + 1 }
  ]) {
    assert.equal(
      messageMedia(reply, source(reply, { ...image, ...change })),
      false,
      JSON.stringify(change)
    )
  }
  for (const file of [
    notes,
    { ...video, kind: "image" },
    { ...image, sizeBytes: 0 },
    { ...image, name: "../secret" },
    { ...image, name: "\u200b" },
    { ...image, fileId: "bad" },
    { ...image, _meta: { hidden: true } },
    { ...image, sessionId: reply.id }
  ]) {
    assert.equal(
      messageMedia({ ...reply, attachments: [file] }, source(reply, file)),
      false,
      file.name
    )
  }
})

test("requires one direct reference in an unambiguous attachment list", () => {
  for (const refs of [
    undefined,
    [image, image],
    [image, { ...image, name: "copy.png" }],
    [image, null],
    [image, { ...notes, private: true }],
    [{ attachment: image }],
    [[image]],
    [notes]
  ]) {
    const item = { ...reply, attachments: refs }
    assert.equal(messageMedia(item, source(reply)), false, JSON.stringify(refs))
  }
})

test("a supplied conversation projection must agree in full including messageId and sibling files", () => {
  const copy = conversation(prompt)
  const media = source(prompt)
  assert.equal(messageMedia(prompt, media, copy), true)
  assert.equal(messageMedia(prompt, media, null), false)
  for (const change of [
    { id: reply.id },
    { sessionId: reply.id },
    { role: "assistant" },
    { text: "" },
    { createdAt: endedAt },
    { messageId: undefined },
    { isGenerating: true },
    { revision: 2 },
    { attachments: undefined },
    { attachments: [image] },
    { attachments: copy.attachments.toReversed() },
    { attribution: { agentId: "other" } },
    { hidden: true }
  ]) {
    assert.equal(messageMedia(prompt, media, { ...copy, ...change }), false, JSON.stringify(change))
  }
})
