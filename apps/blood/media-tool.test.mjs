import assert from "node:assert/strict"
import { test } from "node:test"

import { toolMedia } from "./media-tool.mjs"

const video = {
  fileId: "a10b2dcd-7966-4868-8c92-f7f5d31dc932",
  name: "recording.mp4",
  mimeType: "video/mp4",
  kind: "file",
  sizeBytes: 4096
}
const image = {
  fileId: "tool-image-" + "a".repeat(64),
  name: "Tool image.png",
  mimeType: "image/png",
  kind: "image",
  sizeBytes: 1024
}

function turn(attachment, tool) {
  const createdAt = "2026-04-26T10:30:00.000Z"
  const endedAt = "2026-04-26T10:30:07.000Z"
  const item = {
    id: "5cfd124f-c90e-4d92-82b9-014699bce105",
    sessionId: "0194c307-d1c2-404a-8c89-b017be151caa",
    role: "assistant",
    sequence: 1,
    revision: 6,
    text: "",
    hasDetails: true,
    isGenerating: false,
    createdAt,
    startedAt: createdAt,
    endedAt,
    updatedAt: endedAt,
    stopReason: "end_turn"
  }
  const source = {
    source: "tool",
    itemId: item.id,
    sessionId: item.sessionId,
    createdAt: "2026-04-26T10:30:04.000Z",
    attachment: { ...attachment }
  }
  const payload = {
    sessionUpdate: "tool_call",
    toolCallId: "call_1",
    status: "completed",
    isSnapshot: true,
    statePosition: 11,
    stateRevision: 14,
    ...tool
  }
  const entry = { key: "tool:call_1", position: 11, revision: 14, payload }
  const details = { itemId: item.id, revision: 6, eventCursor: 22, entries: [entry] }
  return { item, source, details, entry, payload, cursor: 22 }
}

function workflow(attachment = video) {
  const { fileId, name, mimeType } = attachment
  const file = { fileId, name, mimeType }
  const call = { path: "browser.record", ok: true, ms: 15, files: [file] }
  const execution = { state: "completed", calls: [{ path: "browser.open", ok: true, ms: 2 }, call] }
  const meta = { codevisorExecution: execution }
  const result = turn(attachment, { kind: "other", title: "mcp__codevisor__execute", _meta: meta })
  return { ...result, meta, execution, call, file }
}

function inline() {
  const indexed = { ...image }
  const part = { type: "image", data: "", mimeType: image.mimeType, attachment: { ...image } }
  const block = { type: "content", content: part }
  const text = { type: "content", content: { type: "text", text: "Preview" } }
  const result = turn(image, {
    kind: "read",
    title: "Read screenshot",
    name: "read",
    locations: [{ path: "shot.png" }],
    toolImages: [indexed],
    content: [text, block]
  })
  return { ...result, indexed, block, part }
}

function allowed({ item, source, details, cursor }) {
  return toolMedia(item, source, details, cursor)
}

function rejects(changes, fixture = workflow) {
  for (const [field, variants] of Object.entries(changes)) {
    for (const patch of variants) {
      const sample = fixture()
      Object.assign(sample[field], patch)
      assert.equal(allowed(sample), false, field + " " + Object.keys(patch).join(","))
    }
  }
}

test("a completed execution exposes each typed file independently of private output", () => {
  const sample = workflow()
  sample.source.durationSeconds = 2.4
  sample.payload.rawInput = { files: [image] }
  sample.payload.rawOutput = { attachment: image }
  sample.payload.chatItemId = sample.item.id
  sample.payload.sessionId = sample.item.sessionId
  sample.call.files.push({ fileId: image.fileId, mimeType: image.mimeType })
  assert.equal(allowed(sample), true)

  delete sample.source.durationSeconds
  sample.source.attachment = { ...image }
  assert.equal(allowed(sample), true)
  sample.call.files.pop()
  assert.equal(allowed(sample), false)
})

test("accepts a completed host execution beside its full final message resource", () => {
  const sample = workflow()
  const { item, details, payload } = sample
  payload.title = "execute"
  payload.name = "execute"
  const text = "Here is the recording."
  const key = "message::answer"
  const field = {
    name: "text",
    revision: 18,
    generation: 1,
    encoding: "text",
    sizeBytes: text.length * 2,
    pageCount: 1
  }
  const resource = { itemId: item.id, entryKey: key, fields: [field] }
  Object.assign(item, {
    text,
    phase: "final",
    messageId: "answer",
    textRevision: 18,
    textGeneration: 1,
    textPosition: 17,
    textResource: resource
  })
  const message = {
    sessionUpdate: "agent_message_patch",
    messageId: "answer",
    phase: "final",
    chatItemId: item.id,
    offset: 0,
    totalLength: text.length,
    generation: 1,
    text,
    stateRevision: 18,
    statePosition: 17,
    detailResource: structuredClone(resource),
    attachments: []
  }
  details.entries.push({ key, position: 17, revision: 18, payload: message })
  assert.equal(allowed(sample), true)
  message.text = text.replace("Here", "That")
  assert.equal(allowed(sample), false)
  message.text = text
  message.detailResource.fields[0].sizeBytes++
  assert.equal(allowed(sample), false)
})

test("inline images require the persisted reference and a public ACP content block on the same tool", () => {
  const sample = inline()
  sample.part.annotations = { audience: ["user", "assistant"] }
  sample.payload.rawOutput = { attachment: video }
  assert.equal(allowed(sample), true)
  sample.payload.rawOutput = sample.payload.content
  delete sample.payload.content
  assert.equal(allowed(sample), false)
  sample.details.entries.push({
    key: "tool:call_2",
    position: 15,
    revision: 16,
    payload: {
      ...sample.payload,
      toolCallId: "call_2",
      statePosition: 15,
      stateRevision: 16,
      toolImages: [],
      content: [sample.block]
    }
  })
  assert.equal(allowed(sample), false)
})

test("raw attachments, private execution copies and text descriptors never grant access", () => {
  const sample = workflow()
  delete sample.payload._meta
  sample.payload.rawInput = sample.meta
  sample.payload.rawOutput = { attachment: video, ...sample.meta }
  sample.payload.content = [
    { type: "content", content: { type: "text", text: JSON.stringify(video) } }
  ]
  assert.equal(allowed(sample), false)
  sample.payload.meta = sample.meta
  assert.equal(allowed(sample), false)

  const generated = turn(image, {
    title: "Generate",
    kind: "image_generation",
    rawOutput: { attachment: image }
  })
  assert.equal(allowed(generated), false)
  generated.item.attachments = [image]
  assert.equal(allowed(generated), false)
})

test("requires the same settled assistant turn and media event within its lifetime", () => {
  rejects({
    item: [
      { role: "user" },
      { id: "other" },
      { sessionId: "other" },
      { hasDetails: false },
      { isGenerating: true },
      { stopReason: "cancelled" },
      { stopReason: undefined },
      { retryable: true },
      { stopKind: "error" },
      { endedAt: undefined },
      { startedAt: "2027-01-01T00:00:00Z" },
      { phase: "commentary" },
      { sequence: -1 },
      { attachments: [video] },
      { attachments: [{ ...image, hidden: true }] },
      { text: "<codevisor-private>" },
      { textResource: {} },
      { origin: "event" },
      { initiatedBy: "agent" },
      { interactions: [{ kind: "question" }] }
    ],
    source: [
      { source: "message" },
      { itemId: "other" },
      { sessionId: "other" },
      { createdAt: "invalid" },
      { createdAt: "2026-04-26T10:29:59.999Z" },
      { createdAt: "2026-04-26T10:30:07.001Z" }
    ]
  })
})

test("binds the complete latest page and snapshots to their independent revisions", () => {
  rejects({
    details: [
      { sessionId: "foreign" },
      { itemId: "foreign" },
      { revision: 7 },
      { eventCursor: 23 },
      { entries: null },
      { previousBefore: "older" },
      { nextAfter: "newer" },
      { hasMore: true },
      { partial: true }
    ],
    entry: [
      { key: "tool:other" },
      { position: 12 },
      { revision: 15 },
      { payload: null },
      { sessionId: "other" }
    ],
    payload: [
      { chatItemId: "other" },
      { sessionId: "other" },
      { statePosition: undefined },
      { stateRevision: 11 },
      { isSnapshot: false },
      { isSnapshot: undefined },
      { sessionUpdate: "tool_call_update" },
      { toolCallId: "other" },
      { detailResource: { fields: [{ name: "content" }] } }
    ]
  })
  for (const invalid of [undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const sample = workflow()
    sample.details.eventCursor = invalid
    sample.cursor = invalid
    assert.equal(allowed(sample), false)
  }
  const sample = workflow()
  sample.entry.revision = sample.payload.stateRevision = 23
  assert.equal(allowed(sample), false)
})

test("requires one unambiguous producing snapshot across ordered entries and calls", () => {
  const sample = workflow()
  const sibling = inline().entry
  sibling.key = "tool:second"
  sibling.payload.toolCallId = "second"
  sibling.position = sibling.payload.statePosition = 15
  sibling.revision = sibling.payload.stateRevision = 16
  sample.details.entries.push(sibling)
  assert.equal(allowed(sample), true)
  sibling.position = sibling.payload.statePosition = sample.entry.revision
  assert.equal(allowed(sample), false)
  sibling.position = sibling.payload.statePosition = 15
  sample.details.entries = [sibling, sample.entry]
  assert.equal(allowed(sample), false)
  sample.details.entries = [sample.entry, sibling]
  sibling.key = "tool:call_1"
  sibling.payload.toolCallId = "call_1"
  assert.equal(allowed(sample), false)
  sample.details.entries.pop()
  sample.execution.calls[0].files = [sample.file]
  assert.equal(allowed(sample), false)
  sample.execution.calls[0].files = [{ ...sample.file, name: "different.mp4" }]
  assert.equal(allowed(sample), false)
})

test("requires completed top-level tools, recognized gateway titles and successful calls", () => {
  rejects({
    payload: [
      { title: "Run" },
      { title: "codevisor.skills" },
      { name: "read" },
      { kind: "read" },
      { kind: "agent" },
      { status: "in_progress" },
      { status: "failed" },
      { exitCode: 1 },
      { parentToolCallId: "parent" },
      { parent_tool_use_id: "parent" },
      { toolCallId: "a/b" }
    ],
    meta: [{ codevisorSubagent: {} }, { codevisorSkill: { ok: true } }],
    execution: [
      { state: "failed" },
      { state: "running" },
      { state: undefined },
      { error: "failure" },
      { calls: [null] }
    ],
    call: [
      { ok: false },
      { ok: undefined },
      { path: "" },
      { path: "<codevisor-hidden>" },
      { files: {} },
      { error: "failure" }
    ]
  })
})

test("withholds hidden, nested or incomplete evidence at every public boundary", () => {
  const restrictions = [
    { private: true },
    { visibility: "internal" },
    { annotations: { audience: ["assistant"] } },
    { audience: ["assistant"] },
    { parentToolCallId: "outer" },
    { isHidden: true },
    { truncated: true },
    { metadata: { hidden: true } }
  ]
  for (const field of [
    "item",
    "source",
    "details",
    "entry",
    "payload",
    "meta",
    "execution",
    "call",
    "file"
  ]) {
    rejects({ [field]: restrictions })
  }
  for (const field of ["block", "part", "indexed"]) rejects({ [field]: restrictions }, inline)
})

test("rejects conflicting or unsafe execution references even if the file ID matches", () => {
  rejects({
    file: [
      { name: "another.mp4" },
      { mimeType: "video/webm" },
      { fileId: "foreign" },
      { kind: "image" },
      { sizeBytes: 4095 },
      { mimeType: undefined },
      { name: "../recording.mp4" }
    ]
  })
  for (const fields of [
    { fileId: "../id" },
    { kind: "video" },
    { sizeBytes: 0 },
    { sizeBytes: 1.25 },
    { name: "\u202efake" },
    { name: "<codevisor-internal>" },
    { name: "../name" },
    { name: "bad\nname" },
    { mimeType: "application/pdf" },
    { mimeType: "video/mp4;param" },
    { private: true }
  ]) {
    const sample = workflow({ ...video, ...fields })
    assert.equal(allowed(sample), false)
  }
})

test("rejects partial, duplicate, nested and mismatched inline image evidence", () => {
  rejects(
    {
      payload: [
        { toolImages: [] },
        { toolImages: [image, image] },
        { content: [] },
        { content: [{ type: "image", attachment: image }] }
      ],
      indexed: [{ sizeBytes: 1 }, { fileId: "other" }, { name: "changed.png" }],
      block: [{ type: "resource" }, { content: { type: "text", text: "", attachment: image } }],
      part: [
        { attachment: { ...image, private: true } },
        { attachment: { ...image, name: "other.png" } },
        { mimeType: "image/jpeg" },
        { data: "base64" },
        { uri: "file:///image" },
        { attachment: undefined }
      ]
    },
    inline
  )
  const sample = inline()
  sample.payload.content.push(sample.block)
  assert.equal(allowed(sample), false)
})

test("a video cannot borrow image visibility or an execution from an unrelated reader", () => {
  const sample = inline()
  sample.source.attachment = { ...video }
  sample.payload.toolImages = [{ ...video }]
  sample.part.mimeType = video.mimeType
  sample.part.attachment = { ...video }
  assert.equal(allowed(sample), false)

  const reader = workflow()
  reader.payload.title = "Read"
  reader.payload.kind = "read"
  reader.payload.rawInput = { name: "mcp__codevisor__execute" }
  assert.equal(allowed(reader), false)
})

test("the same image in an execution and a separate inline tool has ambiguous provenance", () => {
  const sample = workflow(image)
  const other = inline().entry
  other.key = "tool:read"
  other.payload.toolCallId = "read"
  other.position = other.payload.statePosition = 15
  other.revision = other.payload.stateRevision = 16
  sample.details.entries.push(other)
  assert.equal(allowed(sample), false)
})

test("rejects malformed inputs and incomplete or inconsistent snapshot counters", () => {
  const sample = workflow()
  const args = [sample.item, sample.source, sample.details, sample.cursor]
  for (const index of args.keys()) {
    for (const invalid of [undefined, null, [], {}, false, ""]) {
      assert.equal(toolMedia(...args.with(index, invalid)), false)
    }
  }
  sample.entry.position = sample.payload.statePosition = 16
  assert.equal(allowed(sample), false)
  rejects({
    item: [{ textGeneration: 1 }, { textPosition: 0 }, { textRevision: 3 }],
    details: [{ entries: [null] }],
    payload: [{ title: "&lt;codevisor-private&gt;" }, { content: [null] }],
    execution: [{ description: "<codevisor-hidden>" }],
    call: [{ files: [null] }, { machine: "hidden\nline" }]
  })
})

test("a captured image in the reply and the tool must match both sources and the mirror", () => {
  const sample = inline()
  const { item, source, details, cursor } = sample
  item.attachments = [{ ...image }]
  const mirror = structuredClone(item)
  assert.equal(allowed(sample), true)
  assert.equal(toolMedia(item, source, details, cursor, mirror), true)
  mirror.attachments[0].sizeBytes++
  assert.equal(toolMedia(item, source, details, cursor, mirror), false)
  item.attachments[0].name = "Different.png"
  assert.equal(allowed(sample), false)
  item.attachments = [{ ...image }, { ...image }]
  assert.equal(allowed(sample), false)
  item.attachments = [{ ...image }]
  sample.payload.status = "failed"
  assert.equal(allowed(sample), false)
})
