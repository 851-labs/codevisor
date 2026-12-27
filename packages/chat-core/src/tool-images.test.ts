import type { AttachmentRef } from "@codevisor/api"
import { describe, expect, it } from "vitest"

import { toolImageCandidates, replaceImages } from "./tool-images.js"

const toolImage = (data = "aW1hZ2U=") => ({ type: "image", data, mimeType: "image/png" })
const toolUpdate = (rawOutput: unknown, sessionUpdate = "tool_call_update") => ({
  sessionUpdate,
  rawOutput
})

describe("toolImageCandidates", () => {
  it.each([
    ["a tool image", toolUpdate(toolImage()), 1],
    ["a non-tool update", toolUpdate(toolImage(), "agent_message_chunk"), 0],
    ["an image nested too deeply", toolUpdate({ a: { b: { c: { d: { e: toolImage() } } } } }), 0],
    [
      "more images than one event keeps",
      toolUpdate(Array.from({ length: 9 }, (_, i) => toolImage(`aW1n${i}`))),
      8
    ],
    ["an oversized image", toolUpdate(toolImage("A".repeat(28_000_000))), 0],
    ["an image without a mime type", toolUpdate({ type: "image", data: "aW1hZ2U=" }), 0],
    [
      "a linked rather than embedded image",
      toolUpdate({ type: "image", source: { type: "url", url: "https://example.com/a.png" } }),
      0
    ]
  ])("finds %s", (_label, payload, expected) => {
    expect(toolImageCandidates(payload).size).toBe(expected)
  })
})

it("replaces embedded images in either format while keeping nested text and URLs intact", () => {
  const embedded = {
    type: "image",
    source: { type: "base64", media_type: "image/jpeg", data: "aW1hZ2U=" }
  }
  const direct = toolImage()
  const link = { type: "image", source: { type: "url", url: "https://example.com/a.png" } }
  const payload = {
    sessionUpdate: "tool_call",
    content: [embedded, { image: direct }, link, "text", null, toolImage("")]
  }
  const candidates = toolImageCandidates(payload)
  expect([...candidates.keys()]).toEqual([embedded, direct])
  const attachment: AttachmentRef = {
    fileId: "out",
    name: "image.jpg",
    kind: "image",
    sizeBytes: 5,
    mimeType: "image/jpeg"
  }
  const saved = new Map([[embedded, attachment]])
  expect(replaceImages(payload.content, saved, true)).toMatchObject([
    { source: { data: "" }, attachment },
    { image: { data: "" } },
    link,
    "text",
    null,
    { data: "" }
  ])
  expect(replaceImages(direct, saved)).toEqual(direct)
  expect(replaceImages(direct, new Map([[direct, attachment]]))).toEqual({
    ...direct,
    data: "",
    attachment
  })
})
