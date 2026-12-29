import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }
const session = "/v1/sessions/" + sessionId
const transcript = "GET " + session + "/transcript?limit=16&before=4"
const bytes = Buffer.from(
  "47494638396101000100800000ffffff0000002c00000000010001000002024401003b",
  "hex"
)
const photo = {
  ...attachments[0],
  name: "pixel.gif",
  mimeType: "image/gif",
  sizeBytes: bytes.length
}
const download = "GET /v1/files/" + photo.fileId

function setText(item, text) {
  item.text = text
  item.textResource.fields[0].sizeBytes = text.length * 2
}

function addWorkedAnswer({ items, pages }) {
  const answer = items[1]
  answer.hasDetails = true
  const work = "work:" + sessionId + ":" + answer.id + ":" + answer.revision
  const details = session + "/transcript/" + answer.id + "/details"
  const payload = {
    sessionUpdate: "tool_call",
    chatItemId: answer.id,
    toolCallId: "read-notes",
    kind: "read",
    title: "Read notes.txt",
    status: "completed"
  }
  pages.set(details, {
    itemId: answer.id,
    revision: answer.revision,
    entries: [{ position: 1, payload }]
  })
  return { answer, work, details }
}

async function overlap(t, prepare) {
  const server = await historyServer(t, { count: 6 })
  const { items, routes, refresh } = server
  const activity = addWorkedAnswer(server)
  items[0].attachments = [{ ...photo }]
  setText(items[3], "夜".repeat(11800))
  setText(items[5], "朝".repeat(11800))
  refresh()

  routes[download] = () => ({
    status: 200,
    bytes,
    headers: { "Content-Type": photo.mimeType, "Content-Length": String(bytes.length) }
  })
  await prepare?.(server)
  const client = await managedClient(server.home, "read-only")
  t.after(() => client.close())
  const tail = await client.open(sessionId)
  assert.ok(tail.history_key)
  assert.equal(tail.before, "4")
  assert.equal(tail.history_first, 4)
  assert.deepEqual(
    tail.lines.map((line) => line.position),
    [4, 5]
  )
  const earlier = "history:" + sessionId + ":" + tail.before
  return { ...server, ...activity, client, tail, earlier }
}

test("unchanged overlap restores every row and opens the Worked disclosure", posix, async (t) => {
  const { client, earlier, items, tail, work } = await overlap(t)
  const page = await client.open(earlier)
  assert.equal(page.history_key, tail.history_key)
  assert.equal(page.history_request, tail.before)
  assert.equal(page.history_first, 0)
  assert.equal(page.before, "")
  assert.deepEqual(
    [...page.lines, ...tail.lines].map(({ position, message, text }) => [position, message, text]),
    items.map(({ sequence, id, text }) => [sequence, id, text])
  )
  assert.equal(page.lines[1].detail, work)
  const activity = await client.open(page.lines[1].detail)
  assert.equal(activity.steps[0].labels[0].text, "Read notes.txt")
  assert.deepEqual(await client.original(page.lines[0].files[0].preview), bytes)
})

async function expectWithheld(server) {
  const { client, earlier, pages, detail, answer, work, details, requests } = server
  const page = await client.open(earlier).catch((error) => {
    assert.equal(error.message, "Earlier messages are no longer available")
    return null
  })
  if (page !== null) {
    assert.deepEqual(
      page.lines.filter((line) => line.position === 1 || line.message === answer.id || line.detail),
      []
    )
    const wire = JSON.stringify(page)
    assert.ok(!wire.includes(answer.text))
    assert.ok(!wire.includes(work))
  }
  server.refresh()
  pages.set(session, detail)
  await assert.rejects(client.open(work))
  assert.ok(!requests.some((request) => request.startsWith("GET " + details)))
}

function hideMirror(detail) {
  detail.conversation[1].metadata = { hidden: true }
}

test("earlier history withholds an answer hidden only in the mirror", posix, async (t) => {
  const server = await overlap(t, ({ detail }) => hideMirror(detail))
  await expectWithheld(server)
})

function hideItem(detail) {
  detail.items[1].metadata = { hidden: true }
}

function reviseAnswer(detail) {
  setText(detail.items[1], "Revised answer")
  detail.conversation[1].text = detail.items[1].text
}

for (const [conflict, change] of Object.entries({
  "a hidden mirror": hideMirror,
  "a hidden detail item": hideItem,
  "a revised answer": reviseAnswer
})) {
  for (const when of ["before", "after"]) {
    const name = `withhold the answer and Worked for ${conflict} only ${when} the transcript read`
    test(name, posix, async (t) => {
      const server = await overlap(t)
      const { detail, pages, routes } = server
      const changed = structuredClone(detail)
      change(changed)
      if (when === "before") pages.set(session, changed)
      const produce = routes[transcript]
      routes[transcript] = (...args) => {
        const response = produce(...args)
        pages.set(session, when === "after" ? changed : detail)
        return response
      }
      await expectWithheld(server)
    })
  }
}

async function addFile({ root, navigation, pages }) {
  const path = join(root, "notes.txt")
  const content = "Meeting notes"
  await writeFile(path, content)
  navigation.panes.push({
    ...navigation.panes[0],
    id: "notes",
    paneType: "file",
    resourceKind: "file",
    resourceId: path,
    title: "notes.txt"
  })
  pages.set("/v1/fs/document", { path, content })
}

async function leaveChat(t) {
  const server = await overlap(t, addFile)
  const { client, earlier } = server
  const page = await client.open(earlier)
  assert.equal(page.lines[0].position, 0)
  const token = page.lines[0].files[0].preview
  assert.match(token, pictureKey)
  const file = await client.open("file:notes")
  assert.equal(file.document, "Meeting notes")
  return { ...server, token }
}

test("the earlier photo still opens after returning from a file", posix, async (t) => {
  const { client, tail, token } = await leaveChat(t)
  const fresh = await client.open(sessionId)
  assert.equal(fresh.history_key, tail.history_key)
  assert.equal(fresh.history_first, 4)
  assert.deepEqual(
    fresh.lines.map((line) => line.position),
    [4, 5]
  )
  assert.deepEqual(await client.original(token), bytes)
})

test("returning from a file cannot reuse the earlier photo after a revision", posix, async (t) => {
  const { client, items, refresh, token, requests } = await leaveChat(t)
  const start = requests.length
  items[0].revision++
  refresh()
  const fresh = await client.open(sessionId)
  assert.equal(fresh.history_first, 4)
  await assert.rejects(client.original(token), { message: "Image unavailable" })
  assert.ok(!requests.includes(download, start))
})
