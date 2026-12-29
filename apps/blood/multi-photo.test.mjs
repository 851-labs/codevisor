import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { later, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { submission } from "./reader.mjs"
import { selection } from "./staging.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const name = "photo.gif"
const red = pixelGif("ff0000")
const blue = pixelGif("0000ff")
const sessionPath = "/v1/sessions/" + sessionId
const queuePath = sessionPath + "/queue/"
const promptRoute = "POST " + sessionPath + "/prompt"
const uploadRoute = "POST /v1/files?name=" + name
const twoSends = [uploadRoute, promptRoute, uploadRoute, promptRoute]

test("same-named photos queue as separate photo-only follow-ups", posixOnly, async (t) => {
  const { server, first, second } = await queuedPair(t)
  assert.deepEqual(server.writes(), twoSends)
  assert.deepEqual(
    server.files.map((file) => file.data),
    [red, blue]
  )
  assert.notEqual(server.files[0].record.id, server.files[1].record.id)
  assert.notEqual(server.prompts[0].clientActionId, server.prompts[1].clientActionId)

  for (const [index, request] of [first, second].entries()) {
    const { clientActionId, ...body } = server.prompts[index]
    const { record, data } = server.files[index]
    assert.ok(clientActionId)
    assert.notEqual(clientActionId, request.ticket)
    assert.notEqual(record.id, request.files[0])
    assert.deepEqual(body, {
      messageId: request.ticket,
      delivery: "queue",
      text: "",
      attachments: [
        { fileId: record.id, name, mimeType: "image/gif", sizeBytes: data.length, kind: "image" }
      ]
    })
  }
})

test("editing the first photo elsewhere preserves both originals", posixOnly, async (t) => {
  const { server, client, first, second } = await queuedPair(t)
  const text = "Use the caption instead."
  await server.write("PATCH", "/" + first.ticket, { text, attachments: [] })

  const page = await client.open(sessionId)
  assert.deepEqual(cards(page), [
    { id: first.ticket, text, files: 0, steered: false },
    photoCard(second)
  ])
  assert.deepEqual(await client.files.original(first.files[0]), red)
  assert.deepEqual(await client.files.original(second.files[0]), blue)
  assert.deepEqual(server.writes(), [...twoSends, "PATCH " + queuePath + first.ticket])
})

test("the first image cannot confirm the second photo's lost receipt", posixOnly, async (t) => {
  const { server, client, second } = await prepareSecond(t)
  const enqueue = server.routes[promptRoute]
  server.routes[promptRoute] = (body, context) => {
    server.routes[promptRoute] = enqueue
    enqueue(body, context)
    return { disconnect: true }
  }
  assert.equal((await send(client, second)).delivery, "unknown")

  const [firstPost, secondPost] = server.prompts
  const retry = { ...second, retry: true }
  const replace = (attachments) =>
    server.write("PATCH", "/" + second.ticket, { text: second.text, attachments })
  await replace(firstPost.attachments)
  assert.equal((await send(client, retry)).delivery, "unknown")

  await replace(secondPost.attachments)
  await expectQueued(client, retry)
  const patch = "PATCH " + queuePath + second.ticket
  assert.deepEqual(server.writes(), [...twoSends, patch, patch])
})

test("only the second photo reaches history after withdrawing the first", posixOnly, async (t) => {
  const { server, client, first, second } = await queuedPair(t)
  await server.write("DELETE", "/" + first.ticket)
  assert.deepEqual(cards(await client.open(sessionId)), [photoCard(second)])

  completeRemainingPhoto(server)
  const page = await client.open(sessionId)
  assert.deepEqual(cards(page), [])
  assert.deepEqual(page.receipts, [
    { ticket: first.ticket, result: "withdrawn" },
    { ticket: second.ticket, result: "confirmed" }
  ])
  assert.equal(page.queue_ticket, undefined)
  const tickets = new Set([first.ticket, second.ticket])
  const photos = page.lines.filter((line) => tickets.has(line.outgoing))
  assert.deepEqual(
    photos.map((line) => line.outgoing),
    [second.ticket]
  )
  assert.deepEqual(
    photos[0].files.map((file) => file.id),
    [server.files[1].record.id]
  )

  assert.equal((await send(client, { ...second, retry: true })).delivery, "blocked")
  assert.deepEqual(server.writes(), [...twoSends, "DELETE " + queuePath + first.ticket])
})

async function queuedPair(t) {
  const chat = await prepareSecond(t)
  const { client, first, second } = chat
  await expectQueued(client, second)
  assert.deepEqual(cards(await client.open(sessionId)), [photoCard(first), photoCard(second)])
  return chat
}

async function prepareSecond(t) {
  const server = await queuedServer(t, { uploadKind: () => "image" })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const path = join(server.root, name)
  const initial = await client.open(sessionId)
  assert.match(initial.queue_ticket, /^\S+$/)
  const first = await photoRequest(client, path, red, initial.queue_ticket)
  await expectQueued(client, first)

  const pending = await client.open(sessionId)
  assert.deepEqual(cards(pending), [photoCard(first)])
  assert.match(pending.queue_ticket, /^\S+$/, "expected another ticket while the photo is queued")
  assert.notEqual(pending.queue_ticket, first.ticket)
  const second = await photoRequest(client, path, blue, pending.queue_ticket)
  assert.notEqual(first.files[0], second.files[0])
  return { server, client, first, second }
}

function pixelGif(rgb) {
  const header = "47494638396101000100800000"
  const palette = rgb + "ffffff"
  const pixel = "2c00000000010001000002024401003b"
  return Buffer.from(header + palette + pixel, "hex")
}

async function photoRequest(client, path, bytes, ticket) {
  await writeFile(path, bytes)
  const line = "@stage:" + JSON.stringify({ path, release: "" })
  const staged = await selection(line, client.files)
  assert.equal(staged.ok, true)
  assert.equal(staged.asset.name, name)
  const files = [staged.asset.id]
  return { session: sessionId, ticket, text: "", files, delivery: "queue", retry: false }
}

async function send(client, request) {
  const reply = await submission("@send:" + JSON.stringify(request), client.submit)
  assert.equal(reply.ok, true)
  assert.equal(reply.ticket, request.ticket)
  return reply
}

async function expectQueued(client, request) {
  const reply = await send(client, request)
  assert.equal(reply.delivery, "accepted")
  assert.equal(reply.delivered, "queued")
}

function cards(page) {
  return (page.prompts ?? []).map(({ id, text, files, steered }) => ({ id, text, files, steered }))
}

function photoCard({ ticket }) {
  return { id: ticket, text: "", files: 1, steered: false }
}

function completeRemainingPhoto(server) {
  const { detail, navigation, queue } = server
  const { id: messageId, text, attachments } = queue.shift()
  detail.promptQueue = []
  const [prompt, answer] = detail.items
  Object.assign(answer, { isGenerating: false, endedAt: later, stopReason: "end_turn" })
  detail.items.push({
    ...prompt,
    id: "f140447c-4f2a-46ac-844e-a5ab6b87b011",
    sequence: answer.sequence + 1,
    createdAt: later,
    messageId,
    text,
    attachments
  })
  detail.items.push({
    ...answer,
    id: "94bfca63-1467-4df0-ab42-080540d172ae",
    sequence: answer.sequence + 2,
    createdAt: later,
    startedAt: later,
    turnId: "photo-turn",
    messageId: "photo-answer",
    text: "Reviewed."
  })

  setSession(server, {
    sidebarState: "idle",
    sidebarStateChangedAt: later,
    workingStartedAt: undefined
  })
  detail.nextAfter = "after:" + detail.items.at(-1).sequence
  mirrorTranscript(detail)
  detail.eventCursor++
  navigation.eventCursor++
}

test(
  "editing an accepted photo before first refresh preserves the original and allows another follow-up",
  posixOnly,
  async (t) => {
    const { server, client, first, second } = await prepareSecond(t)
    await expectQueued(client, second)
    const text = "Replace this image with a note."
    await server.write("PATCH", "/" + second.ticket, { text, attachments: [] })
    const page = await client.open(sessionId)
    assert.deepEqual(cards(page), [
      photoCard(first),
      { id: second.ticket, text, files: 0, steered: false }
    ])
    assert.equal(page.confirmed, undefined)
    assert.deepEqual(
      page.receipts,
      [first, second].map(({ ticket }) => ({ ticket, result: "queued" }))
    )
    assert.ok(page.queue_ticket && page.queue_ticket !== second.ticket)
    assert.deepEqual(await client.files.original(second.files[0]), blue)
    assert.equal((await send(client, { ...second, retry: true })).delivery, "blocked")
    assert.deepEqual(server.writes(), [...twoSends, "PATCH " + queuePath + second.ticket])
  }
)
