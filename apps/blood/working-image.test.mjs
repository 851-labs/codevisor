import assert from "node:assert/strict"
import { test } from "node:test"

import { workingSteps } from "./working-steps.mjs"

const target = { id: "turn", chat: "chat", revision: 8, cursor: 42 }
const kind = "image_generation"
const generating = { kind, text: "Generating image…" }
const generated = { kind, text: "Generated image" }

function project(...entries) {
  const page = { itemId: target.id, eventCursor: target.cursor, revision: target.revision, entries }
  return workingSteps(page, target)
}

function call(position, status, fields = {}) {
  const toolCallId = "call-" + position
  const revision = position + 10
  const payload = {
    sessionUpdate: "tool_call",
    toolCallId,
    kind,
    status,
    isSnapshot: true,
    statePosition: position,
    stateRevision: revision,
    ...fields
  }
  return { key: "tool:" + toolCallId, position, revision, payload }
}

test("pending and running images show only the generation label", () => {
  const fields = {
    title: "Private title",
    prompt: "Private prompt",
    rawInput: { prompt: "Private input" },
    content: [{ type: "content", content: { type: "text", text: "Private preview" } }],
    _meta: { provider: "Private provider", requestId: "private-request" }
  }
  for (const status of ["pending", "in_progress"]) {
    assert.deepEqual(project(call(1, status, fields)), [generating], status)
  }
})

test("completed images expose neither the attachment nor a separate body resource", () => {
  const attachment = {
    fileId: "generated-" + "a".repeat(64),
    name: "private.png",
    mimeType: "image/png",
    sizeBytes: 42,
    kind: "image"
  }
  const inline = call(1, "completed", { rawOutput: { attachment } })
  assert.deepEqual(project(inline), [generated])

  const stored = call(2, "completed")
  stored.payload.detailResource = {
    itemId: target.id,
    entryKey: stored.key,
    fields: [{ name: "rawOutput", revision: stored.revision, encoding: "json", sizeBytes: 20000 }]
  }
  assert.deepEqual(project(stored), [generated])
})

test("failed and cancelled generations keep distinct outcomes without error details", () => {
  const failed = call(2, "failed", {
    title: "Could not save generated image",
    rawOutput: { message: "Private error", failure: { type: "usageLimitExceeded" } }
  })
  const cancelled = call(3, "cancelled", { error: "Private reason" })
  assert.deepEqual(project(call(1, "completed"), failed, cancelled, call(4, "pending")), [
    generated,
    { kind, text: "Image generation failed", failed: true },
    { kind, text: "Image generation cancelled" },
    generating
  ])
})

test("image counts stay visible beside mixed tools and separate active from completed calls", () => {
  const entries = [
    call(1, "in_progress", { kind: "read" }),
    call(2, "pending", { kind: "execute" }),
    call(3, "pending"),
    call(4, "in_progress"),
    call(5, "completed"),
    call(6, "completed"),
    call(7, "completed", { kind: "edit" })
  ]
  assert.deepEqual(project(...entries), [
    { kind: "other", text: "Using 2 tools" },
    { kind, text: "Generating 2 images…" },
    { kind, text: "Generated 2 images" },
    { kind: "edit", text: "Edited a file" }
  ])
})

test("nested, private and incomplete images neither count nor split a public group", () => {
  const entries = [
    call(1, "pending"),
    call(2, "completed", { parentToolCallId: "agent" }),
    call(3, "failed", { _meta: { codevisorSubagent: { taskId: "child" } } }),
    call(4, "in_progress", { metadata: { visibility: "internal" } }),
    call(5, "pending", { audience: ["assistant"] }),
    { ...call(6, "cancelled"), private: true },
    call(7, "completed", { isSnapshot: false }),
    call(8, "completed", { sessionUpdate: "tool_call_update" }),
    call(9, "failed", { stateRevision: 0 }),
    call(10, "in_progress")
  ]
  assert.deepEqual(project(...entries), [{ kind, text: "Generating 2 images…" }])
})
