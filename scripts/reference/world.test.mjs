import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"

import { feedFile, postedThreads } from "./feed.mjs"
import { transcriptOf } from "./transcripts.mjs"
import { chats, machines } from "./world.mjs"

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

test("the machine stats endpoint reports whole bytes", () => {
  for (const { memory, disk } of machines) {
    for (const usage of [memory, disk]) {
      if (!usage) continue
      assert.ok(Number.isSafeInteger(usage.usedBytes))
      assert.ok(Number.isSafeInteger(usage.totalBytes))
    }
  }
})

test("the feed has the same posts, and every picture in them is there", async () => {
  const text = (await samples("feed/posts")).replaceAll("\n", " ")
  for (const post of postedThreads.flat()) {
    assert.ok(text.includes(post.text.replaceAll("\n", " ")), post.text)
    assert.ok(text.includes(`${post.minutes}, `), `${post.minutes} minutes`)
    for (const { fileId } of post.media ?? []) assert.ok(await feedFile(`/v1/files/${fileId}`))
  }
  assert.equal(await feedFile("/v1/files/..%2Fart%2Fsecret.png"), undefined)
})

test("the proposed API plan uses the client plan and waits for approval", async () => {
  const chat = chats.find(({ title }) => title === "Add rate limiting to the API")
  const page = transcriptOf(chat, 5)
  const plan = page.items.at(-1)
  assert.equal(page.pendingPlanApproval, true)
  assert.ok((await samples("chats")).includes(plan.text))
  const sample = await samples("composer/questions")
  for (const line of plan.planDocument.split("\n")) assert.ok(sample.includes(line))
})

test("a permission example leaves the regular flag question alone", () => {
  const chat = chats.find(({ title }) => title === "Fix search for flag emoji")
  const approval = transcriptOf({ ...chat, example: true }, 3).pendingQuestion
  assert.equal(approval.questions[0].isApproval, true)
  assert.equal(transcriptOf(chat, 3).pendingQuestion.questionId, "flag-search")
})
