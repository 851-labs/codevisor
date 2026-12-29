import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import {
  createdAt,
  later,
  messageId as answerId,
  mirrorTranscript,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { submission } from "./reader.mjs"
import { selection } from "./staging.mjs"
import { worktree } from "./worktree.mjs"

const photo = fileURLToPath(new URL("../www/public/codevisor-icon.png", import.meta.url))
const sessionPath = "/v1/sessions/" + sessionId
const queuePath = sessionPath + "/queue"
const uploadRoute = "POST /v1/files?name=codevisor-icon.png"
const promptRoute = "POST " + sessionPath + "/prompt"

test("a photo-only follow-up uploads once and queues the server reference", async (t) => {
  const chat = await photoChat(t)
  const { client, request } = chat
  assert.deepEqual(writes(chat), [])

  const reply = await submission("@send:" + JSON.stringify(request), client.submit)
  assert.deepEqual(reply, {
    route: "@send",
    ok: true,
    ticket: request.ticket,
    delivery: "accepted",
    delivered: "queued"
  })
  assert.equal(await client.submit({ ...request, retry: true }), "queued")
  await checkPhotoPrompt(chat)
})

test("replacing the agent session during the photo upload blocks the queue POST", async (t) => {
  const chat = await photoChat(t, {
    onUpload(state) {
      setSession(state, { agentSessionId: "replacement-agent" })
      advance(state)
    }
  })
  const { client, request } = chat

  assert.equal(await client.submit(request), "blocked")
  assert.deepEqual(writes(chat), [uploadRoute])
  assert.deepEqual(chat.files[0].data, await readFile(photo))
  assert.deepEqual(chat.prompts, [])

  const next = await client.open(sessionId)
  assert.ok(next.queue_ticket)
  assert.notEqual(next.queue_ticket, request.ticket)
})

test("a lost photo receipt recovers as queued and only the history echo confirms it", async (t) => {
  const chat = await photoChat(t, { text: "Check this icon.", disconnect: true })
  const { client, request } = chat
  const retry = { ...request, retry: true }
  assert.equal(await client.submit(request), "unknown")
  await checkPhotoPrompt(chat)

  const [image] = chat.prompts[0].attachments
  publishQueue(chat)
  const [queued] = chat.pages.get(queuePath)
  queued.attachments[0].fileId = request.files[0]
  assert.equal(await client.submit(retry), "unknown")

  queued.attachments[0].fileId = image.fileId
  const pending = await client.open(sessionId)
  assert.equal(pending.following, true)
  assert.equal(pending.confirmed, undefined)
  assert.equal(pending.edited, undefined)
  assert.deepEqual(pending.receipts, [{ ticket: request.ticket, result: "queued" }])
  assert.match(pending.queue_ticket, /^\S+$/)
  assert.notEqual(pending.queue_ticket, request.ticket)
  assert.equal(pending.ticket, undefined)
  assert.equal(await client.submit(retry), "blocked")

  publishHistory(chat)
  const history = await client.open(sessionId)
  assert.equal(history.confirmed, request.ticket)
  assert.deepEqual(history.receipts, [{ ticket: request.ticket, result: "confirmed" }])
  const line = history.lines.at(-1)
  assert.equal(line.outgoing, request.ticket)
  assert.equal(line.text, request.text)
  assert.deepEqual(
    line.files.map((file) => file.id),
    [image.fileId]
  )
  assert.equal(line.files[0].image, true)
  assert.equal(await client.submit(retry), "blocked")
  assert.deepEqual(writes(chat), [uploadRoute, promptRoute])
})

async function photoChat(t, { text = "", onUpload, disconnect = false } = {}) {
  const routes = {}
  const server = await localServer(t, {
    routes,
    uploadKind() {
      onUpload?.(chat)
      return "image"
    }
  })
  const chat = { ...server, navigation: server.pages.get("/v1/navigation") }
  startTurn(chat)

  routes[promptRoute] = (body) => {
    chat.prompts.push(body)
    if (disconnect) return { disconnect: true }
    return {
      status: 202,
      body: { accepted: true, sessionId, queueItemId: body.messageId, delivered: "queued" }
    }
  }

  const client = await worktree(server.root, { live: true })
  t.after(() => client.close())
  const request = await photoRequest(client, text)
  return { ...chat, client, request }
}

function startTurn({ navigation, detail }) {
  setSession({ navigation, detail }, { sidebarState: "inProgress", workingStartedAt: createdAt })
  Object.assign(detail.items.at(-1), {
    id: answerId,
    turnId: "review-turn",
    startedAt: createdAt,
    isGenerating: true
  })
  detail.eventCursor = navigation.eventCursor
  mirrorTranscript(detail)
}

async function photoRequest(client, text) {
  const page = await client.open(sessionId)
  const ticket = page.queue_ticket
  assert.ok(ticket)
  assert.equal(page.lines.at(-1).streaming, true)

  const line = "@stage:" + JSON.stringify({ path: photo, release: "" })
  const staged = await selection(line, client.files)
  assert.equal(staged.ok, true)
  const files = [staged.asset.id]
  return { session: sessionId, ticket, text, files, delivery: "queue", retry: false }
}

function writes({ requests }) {
  return requests.filter((request) => !request.startsWith("GET "))
}

async function checkPhotoPrompt(chat) {
  const { files, prompts, request } = chat
  assert.deepEqual(writes(chat), [uploadRoute, promptRoute])
  const [{ data, record }] = files
  assert.deepEqual(data, await readFile(photo))
  assert.notEqual(record.id, request.files[0])

  const { ticket, text } = request
  const [{ clientActionId }] = prompts
  assert.ok(clientActionId)
  assert.notEqual(clientActionId, ticket)
  const image = {
    fileId: record.id,
    name: "codevisor-icon.png",
    mimeType: "image/png",
    sizeBytes: data.length,
    kind: "image"
  }
  assert.deepEqual(prompts, [
    { text, messageId: ticket, clientActionId, delivery: "queue", attachments: [image] }
  ])
}

function advance({ navigation, detail }) {
  navigation.eventCursor++
  detail.eventCursor++
}

function publishQueue(chat) {
  const { messageId: id, text, attachments } = chat.prompts[0]
  const row = { id, sessionId, text, attachments, createdAt: later, updatedAt: later }
  chat.detail.promptQueue = [row]
  chat.pages.set(queuePath, [structuredClone(row)])
  advance(chat)
}

function publishHistory(chat) {
  const { detail, pages } = chat
  const [{ id: messageId, text, attachments }] = detail.promptQueue
  detail.promptQueue = []
  pages.set(queuePath, [])

  const [prompt, answer] = detail.items
  Object.assign(answer, { isGenerating: false, endedAt: later })
  detail.items.push({
    ...prompt,
    id: "c47a85d6-f42f-4a4c-a210-40740ac59424",
    sequence: answer.sequence + 1,
    createdAt: later,
    messageId,
    text,
    attachments
  })
  mirrorTranscript(detail)
  advance(chat)
}
