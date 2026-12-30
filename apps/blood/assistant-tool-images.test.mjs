import assert from "node:assert/strict"
import { test } from "node:test"

import { assistantMedia, assistantReferences } from "./assistant-media.mjs"
import { ChatPictures } from "./chat-pictures.mjs"
import { conversation } from "./conversation.mjs"
import {
  chat,
  createdAt,
  later,
  messageId,
  mirrorTranscript,
  sessionId
} from "./delivery-fixture.mjs"
import { locateMedia } from "./media-origin.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { thumbnailTokens } from "./transcript-thumbnails.mjs"
import { validAttachments } from "./upload-rules.mjs"

const [upload, notes] = attachments
const voiceAgent = "5ca11ed0-0000-4000-8000-000000000001"
const digest = "0123456789abcdef".repeat(4)
const tool = {
  fileId: "tool-image-" + digest,
  name: "Tool image.png",
  mimeType: "image/png",
  sizeBytes: 812,
  kind: "image"
}
const generated = { ...tool, fileId: "generated-" + digest, name: "Generated image.png" }
const link = "https://attachments.codevisor.invalid/" + tool.fileId

function snapshot(files = [tool], text = "") {
  const { detail, expected } = chat()
  const answer = detail.items[1]
  Object.assign(answer, {
    id: messageId,
    turnId: "turn-2",
    startedAt: createdAt,
    endedAt: later,
    stopReason: "end_turn",
    hasDetails: true,
    revision: 6,
    text,
    attachments: files
  })
  if (text) Object.assign(answer, finalText(text))
  else delete answer.phase

  mirrorTranscript(detail)
  const page = JSON.parse(JSON.stringify(detail))
  return { expected, page, item: page.items[1], copy: page.conversation[1] }
}

function finalText(text) {
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: text.length * 2,
    revision: 5,
    generation: 1,
    pageCount: 1
  }
  return {
    messageId: "answer",
    textPosition: 4,
    textRevision: 5,
    textGeneration: 1,
    textResource: { itemId: messageId, entryKey: "message::answer", fields: [field] }
  }
}

test("a mirrored final answer keeps mixed files in order and uses verified transcript labels", () => {
  const files = [notes, tool, generated, upload]
  const text = "[View screenshot](" + link + ")\n![Duplicate](" + link + "?name=other.png)"
  const { expected, page, item } = snapshot(files, text)
  assert.deepEqual(assistantReferences(files), files)
  assert.deepEqual(assistantMedia(item, page), files)

  const line = conversation(expected, page).lines[1]
  assert.equal(line.text, "View screenshot\n")
  assert.equal(line.assistant_files, true)
  assert.deepEqual(line.files, [
    { id: notes.fileId, name: notes.name, image: false },
    { id: tool.fileId, name: "Tool image.png", image: true },
    { id: generated.fileId, name: generated.name, image: true },
    { id: upload.fileId, name: upload.name, image: true }
  ])
})

test("an image-only answer has one preview with or without matching Markdown", () => {
  for (const text of ["", "![Screenshot](" + link + ")"]) {
    const { expected, page } = snapshot([tool], text)
    const reply = conversation(expected, page)
    const pictures = new ChatPictures({})
    pictures.offer(expected, page, reply)

    assert.equal(reply.lines.length, 2)
    const line = reply.lines[1]
    assert.equal(line.message, messageId)
    assert.equal(line.text, "")
    assert.equal(line.files.length, 1)
    assert.match(line.files[0].preview, pictureKey)
    assert.deepEqual([...thumbnailTokens(reply)], [line.files[0].preview])
  }
})

test("the gallery verifies message images against the whole mirrored attachment list", async () => {
  const { page, copy } = snapshot([generated, notes, tool], "![Screenshot](" + link + ")")
  const sources = [tool, generated].map((attachment) => ({
    source: "message",
    sessionId,
    itemId: messageId,
    createdAt,
    attachment: { ...attachment }
  }))
  const locate = () => locateMedia(page.session, sources, async () => page)
  assert.deepEqual([...(await locate()).keys()], sources)

  copy.attachments[2].sizeBytes++
  assert.equal((await locate()).size, 0)
})

test("only the exact lowercase tool image ID is accepted, exclusively for assistant files", () => {
  const image = { ...tool, fileId: "tool-image-" + "f".repeat(64) }
  assert.deepEqual(assistantReferences([image]), [image])
  assert.equal(validAttachments([tool]), false)
  for (const fileId of [
    "Tool-image-" + digest,
    "tool-image-" + digest.toUpperCase(),
    "tool-image-" + digest.slice(1),
    "tool-image-g" + digest.slice(1),
    tool.fileId + "0",
    tool.fileId + "?preview=1",
    "../" + tool.fileId,
    tool.fileId + "\n",
    [tool.fileId]
  ]) {
    assert.equal(assistantReferences([{ ...tool, fileId }]), undefined, String(fileId))
  }
})

test("tool image names follow the stored MIME subtype before any structured suffix", () => {
  const vector = { ...tool, name: "Tool image.svg", mimeType: "image/svg+xml" }
  assert.deepEqual(assistantReferences([vector]), [vector])
  const jpeg = { ...tool, name: "Tool image.jpeg", mimeType: "image/jpeg" }
  assert.deepEqual(assistantReferences([jpeg]), [jpeg])
})

test("one noncanonical tool image invalidates even an otherwise matching mixed answer", () => {
  for (const change of [
    { name: "Tool image.jpeg" },
    { name: "../Tool image.png" },
    { kind: "file" },
    { kind: "file", name: "Voice.wav", mimeType: "audio/wav" },
    { mimeType: "IMAGE/png" },
    { mimeType: "image/png; charset=utf-8" },
    { mimeType: "image/png+" + "x".repeat(128) },
    { sizeBytes: -1 },
    { sizeBytes: 1.5 },
    { sizeBytes: 500 * 1024 * 1024 + 1 },
    { path: "/private/image.png" },
    { private: true }
  ]) {
    const { item, page } = snapshot([notes, { ...tool, ...change }])
    assert.equal(assistantMedia(item, page), undefined, JSON.stringify(change))
  }
  assert.equal(assistantReferences([tool, generated, { ...tool }]), undefined)
})

test("private, voice, raw tool and mismatched snapshots cannot supply assistant images", () => {
  for (const change of [
    { visibility: "private" },
    { initiatedBy: "agent" },
    { sentByAgentId: voiceAgent, sentByAgentMachineId: "local" },
    { isGenerating: true },
    { parentToolCallId: "nested" },
    { toolImages: [tool] },
    { rawOutput: { attachment: tool } }
  ]) {
    const { page, item } = snapshot()
    Object.assign(item, change)
    mirrorTranscript(page)
    assert.equal(assistantMedia(item, page), undefined, JSON.stringify(change))
  }

  const { page, item, copy, expected } = snapshot()
  copy.attachments = [generated]
  assert.equal(assistantMedia(item, page), undefined)
  assert.equal(conversation(expected, page).lines.length, 1)
})
