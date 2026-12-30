import assert from "node:assert/strict"
import { test } from "node:test"

import { toolMedia } from "./media-tool.mjs"

const image = {
  fileId: "tool-image-" + "a".repeat(64),
  name: "Tool image.png",
  mimeType: "image/png",
  kind: "image",
  sizeBytes: 120
}
const second = { ...image, fileId: "tool-image-" + "b".repeat(64), sizeBytes: 231 }
const text = { type: "text", text: "Screenshot" }

function claude(file = image) {
  const source = { type: "base64", media_type: file.mimeType, data: "" }
  return { type: "image", source, attachment: { ...file } }
}

function direct(file = image) {
  return { type: "image", data: "", mimeType: file.mimeType, attachment: { ...file } }
}

function block(content) {
  return { type: "content", content }
}

function sample(rawOutput, fields = {}) {
  const createdAt = "2026-04-26T10:30:00.000Z"
  const endedAt = "2026-04-26T10:30:07.000Z"
  const item = {
    id: "turn",
    sessionId: "chat",
    role: "assistant",
    sequence: 1,
    revision: 6,
    text: "",
    hasDetails: true,
    isGenerating: false,
    createdAt,
    endedAt,
    updatedAt: endedAt,
    stopReason: "end_turn"
  }
  const source = {
    source: "tool",
    itemId: item.id,
    sessionId: item.sessionId,
    createdAt,
    attachment: { ...image }
  }
  const payload = {
    sessionUpdate: "tool_call",
    toolCallId: "call",
    title: "Read screenshot",
    kind: "read",
    status: "completed",
    isSnapshot: true,
    statePosition: 2,
    stateRevision: 3,
    toolImages: [{ ...image }],
    rawOutput,
    ...fields
  }
  const entry = { key: "tool:call", position: 2, revision: 3, payload }
  const details = { itemId: item.id, revision: 6, eventCursor: 9, entries: [entry] }
  return { item, source, details, payload }
}

function allowed({ item, source, details }) {
  return toolMedia(item, source, details, 9)
}

test("a settled image-only Claude read authorizes the stored file without returning raw data", () => {
  const turn = sample([claude()], { rawInput: { file_path: "/repo/screenshot.png" } })
  const before = structuredClone(turn)
  assert.equal(allowed(turn), true)
  assert.deepEqual(turn, before)

  turn.payload.rawOutput.unshift(text)
  turn.payload.content = []
  assert.equal(allowed(turn), true)
  turn.payload.status = "failed"
  assert.equal(allowed(turn), false)
})

test("MCP results bind every public part to its own indexed reference", () => {
  const raw = { content: [text, direct(), direct(second)], isError: false, structuredContent: null }
  raw.content[1].annotations = { audience: ["user", "assistant"] }
  const turn = sample(raw, {
    title: "browser.capture",
    kind: "other",
    toolImages: [{ ...image }, { ...second }]
  })
  assert.equal(allowed(turn), true)
  turn.source.attachment = { ...second }
  assert.equal(allowed(turn), true)
  turn.source.attachment.sizeBytes++
  assert.equal(allowed(turn), false)
  turn.source.attachment = { ...image }
  raw.content[2].attachment.name = "different.png"
  assert.equal(allowed(turn), false)
})

test("raw output never substitutes for missing, partial or conflicting image evidence", () => {
  for (const toolImages of [undefined, [], [second], [image, second], [image, image]])
    assert.equal(allowed(sample([claude()], { toolImages })), false)

  for (const change of [
    { fileId: "different" },
    { name: "copy.png" },
    { kind: "file" },
    { sizeBytes: undefined },
    { sizeBytes: image.sizeBytes + 1 },
    { mimeType: "image/jpeg" },
    { path: "shot.png" }
  ]) {
    const part = claude()
    Object.assign(part.attachment, change)
    assert.equal(allowed(sample([part])), false)
  }

  for (const raw of [
    [claude(), claude()],
    { content: [direct(), direct()] },
    { content: [direct(), direct(second)] },
    { content: [text] },
    [block(direct())],
    [text, [claude()]],
    { result: { content: [direct()] } },
    { content: [{ type: "resource", resource: direct() }] },
    { attachment: image },
    JSON.stringify([claude()])
  ])
    assert.equal(allowed(sample(raw)), false)
})

test("only stripped inline images with a single matching MIME declaration qualify", () => {
  for (const change of [
    { type: "url" },
    { url: "file:///shot.png" },
    { data: "aW1hZ2U=" },
    { data: undefined },
    { media_type: "image/jpeg" },
    { attachment: image }
  ]) {
    const part = claude()
    Object.assign(part.source, change)
    assert.equal(allowed(sample([part])), false)
  }
  for (const change of [
    { data: "aW1hZ2U=" },
    { data: undefined },
    { mimeType: "image/jpeg" },
    { source: claude().source },
    { uri: "file:///shot.png" },
    { attachment: null }
  ])
    assert.equal(allowed(sample({ content: [{ ...direct(), ...change }] })), false)
})

test("a private, redacted, nested or failed result invalidates even a public ACP mirror", () => {
  for (const change of [
    { private: true },
    { redacted: true },
    { isRedacted: true },
    { metadata: { hidden: true } },
    { parentToolCallId: "outer" },
    { parent_tool_use_id: "outer" },
    { annotations: { audience: ["assistant"] } },
    { visibility: "internal" },
    { truncated: true }
  ]) {
    const part = claude()
    const raw = { content: [{ ...text }, direct()] }
    for (const target of [part, part.source, part.attachment, raw, ...raw.content]) {
      const output = [part, part.source, part.attachment].includes(target) ? [part] : raw
      const turn = sample(output, { content: [block(direct())] })
      assert.equal(allowed(turn), true)
      Object.assign(target, change)
      assert.equal(allowed(turn), false)
      for (const key of Object.keys(change)) delete target[key]
    }
  }

  for (const fields of [
    { isError: true },
    { isError: "false" },
    { error: "failure" },
    { status: "failed" },
    { structuredContent: { content: [direct()] } },
    { _meta: { redacted: true } }
  ])
    assert.equal(
      allowed(sample({ content: [direct()], ...fields }, { content: [block(direct())] })),
      false
    )
})

test("hidden text and malformed siblings cannot be skipped to reach a stored image", () => {
  for (const sibling of [
    null,
    { type: "text", text: "&lt;code**visor-private>" },
    { type: "text", text: "hidden\u202e" },
    { type: "text", text: "preview", attachment: image },
    { type: "tool_result", content: [claude()] }
  ]) {
    assert.equal(allowed(sample([sibling, claude()])), false)
    assert.equal(allowed(sample({ content: [direct(), sibling] })), false)
  }
})

test("redaction markers split across adjacent text parts still withhold the image", () => {
  const parts = [
    { type: "text", text: "&lt;co" },
    { type: "text", text: "de**visor-private>" }
  ]
  assert.equal(allowed(sample([...parts, claude()])), false)
  assert.equal(allowed(sample({ content: [...parts, direct()] })), false)
})

test("one stored image may be mirrored in ACP and raw output on the same snapshot", () => {
  for (const raw of [[claude()], { content: [direct()] }]) {
    const turn = sample(raw, { content: [block(text), block(direct())] })
    assert.equal(allowed(turn), true)
    turn.payload.toolImages.push({ ...image })
    assert.equal(allowed(turn), true)
    turn.payload.toolImages[0].sizeBytes++
    assert.equal(allowed(turn), false)
    turn.payload.toolImages = [image, image, image]
    assert.equal(allowed(turn), false)
  }
})

test("a bare attachment can agree with ACP but never supply missing image evidence", () => {
  const raw = { attachment: { ...image } }
  const turn = sample(raw, { content: [block(direct())] })
  assert.equal(allowed(turn), true)
  raw.attachment.sizeBytes++
  assert.equal(allowed(turn), false)
  raw.attachment = { ...second }
  assert.equal(allowed(turn), false)
  raw.attachment = { kind: "file" }
  assert.equal(allowed(turn), false)
})

test("no mixing, partial fallback or conflicting bytes across ACP and raw results", () => {
  for (const content of [
    null,
    [block(text)],
    [block(direct(second))],
    [block({ ...direct(), data: "aW1hZ2U=" })],
    [block(direct()), block(direct())]
  ])
    assert.equal(allowed(sample([claude()], { content })), false)

  const content = [block(direct())]
  for (const raw of [
    [claude(second)],
    [claude(), claude()],
    [{ ...claude(), data: "aW1hZ2U=" }],
    { content: [{ ...direct(), data: "aW1hZ2U=" }] },
    { content: [{ ...direct(), attachment: { ...image, sizeBytes: 1 } }] },
    { content: [direct(), direct(second)] },
    { result: [claude()] }
  ])
    assert.equal(allowed(sample(raw, { content })), false)

  const turn = sample([claude(second)], { content, toolImages: [image, second] })
  assert.equal(allowed(turn), false)
})

test("the same raw image on two tools is ambiguous even when both snapshots match", () => {
  const turn = sample([claude()])
  const payload = {
    ...turn.payload,
    toolCallId: "later",
    statePosition: 4,
    stateRevision: 5,
    rawOutput: { content: [direct()] }
  }
  turn.details.entries.push({ key: "tool:later", position: 4, revision: 5, payload })
  assert.equal(allowed(turn), false)
  payload.toolImages = [second]
  payload.rawOutput.content = [direct(second)]
  assert.equal(allowed(turn), true)
})

test("a completion stored without a start title can prove images but cannot stand in for a gateway", () => {
  for (const raw of [[claude()], { content: [direct()] }]) {
    const turn = sample(raw)
    delete turn.payload.title
    delete turn.payload.kind
    assert.equal(allowed(turn), true)

    for (const change of [
      { title: "" },
      { title: "&lt;codevisor-private>" },
      { name: "mcp__codevisor__execute" },
      { kind: "execute" },
      { _meta: { codevisorExecution: { state: "completed", calls: [] } } },
      { toolImages: [] },
      { status: "in_progress" },
      { isSnapshot: false }
    ]) {
      const copy = structuredClone(turn)
      Object.assign(copy.payload, change)
      assert.equal(allowed(copy), false)
    }
  }
})

test("a stored mirror accounts for every copy within the server image limits", () => {
  const images = Array.from({ length: 4 }, (_, i) => ({
    ...image,
    fileId: "tool-image-" + String(i).repeat(64)
  }))
  const turn = sample(
    { content: images.map(direct) },
    {
      content: images.map((file) => block(direct(file))),
      toolImages: structuredClone([...images, ...images])
    }
  )
  turn.source.attachment = { ...images[0] }
  assert.equal(allowed(turn), true)
  turn.payload.toolImages.pop()
  assert.equal(allowed(turn), false)
  turn.payload.toolImages.push({ ...images[0] })
  assert.equal(allowed(turn), false)

  const tooMany = Array.from({ length: 9 }, (_, i) => ({
    ...image,
    fileId: "tool-image-" + String(i).repeat(64)
  }))
  const excess = sample(tooMany.map(claude), { toolImages: tooMany })
  excess.source.attachment = { ...tooMany[0] }
  assert.equal(allowed(excess), false)
  const large = { ...image, sizeBytes: 20 * 1024 * 1024 + 1 }
  const oversized = sample([claude(large)], { toolImages: [large] })
  oversized.source.attachment = { ...large }
  assert.equal(allowed(oversized), false)
})
