import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"

import { transcriptOf } from "./transcripts.mjs"
import { chats } from "./world.mjs"

const samples = (name) =>
  readFile(new URL(`../../apps/client/samples/${name}.blood`, import.meta.url), "utf8")

test("the new client has the same made-up chats in the same projects", async () => {
  const text = await samples("samples")
  const written = [...text.matchAll(/workspace\("(?:laptop|studio|vps)", "([^"$]+)", "([^"$]+)"/g)]
  assert.deepEqual(
    written.map(([, project, title]) => [project, title]),
    chats.map((chat) => [chat.project.name, chat.title])
  )
})

test("the finished chat has the same words", async () => {
  const text = [await samples("chats"), await samples("transcript/history")].join("\n")
  const { items } = transcriptOf(
    chats.find((chat) => chat.title === "Add skin tones to the picker"),
    1
  )
  for (const item of items) assert.ok(text.includes(item.text), item.text)
})

test("the media prompt uses the same files as the client", async () => {
  const text = await samples("chats")
  const { items } = transcriptOf(
    chats.find((chat) => chat.title === "Show fan speed in the menu bar"),
    1
  )
  assert.equal(items[0].attachments.length, 2)
  for (const { fileId, name } of items[0].attachments) {
    assert.ok(text.includes(`file_id: "${fileId}", name: "${name}"`))
  }
})
