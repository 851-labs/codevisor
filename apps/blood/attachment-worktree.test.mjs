import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { mirrorTranscript, createdAt, sessionId } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { submission } from "./reader.mjs"
import { selection } from "./staging.mjs"
import { worktree } from "./worktree.mjs"

async function attach(client, path) {
  const chosen = await selection("@stage:" + JSON.stringify({ path, release: "" }), client.files)
  assert.equal(chosen.ok, true)
  return chosen.asset.id
}

test("the worktree bridge sends the selected versions exactly once and recognizes the file-only echo", async (t) => {
  const { root, files, prompts, detail } = await localServer(t)
  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  const page = await client.open(sessionId)
  assert.ok(page.ticket)
  const data = Buffer.alloc(283000, 55)
  const path = join(root, "change & test 🌱.txt")
  await writeFile(path, data)
  const first = await attach(client, path)
  await writeFile(path, "")
  const second = await attach(client, path)
  await writeFile(path, "changed")
  assert.deepEqual(files, [])
  const line =
    "@send:" +
    JSON.stringify({
      ticket: page.ticket,
      session: sessionId,
      text: "",
      files: [first, second],
      retry: false
    })
  assert.equal((await submission(line, client.submit)).delivery, "accepted")
  await submission(line, client.submit)
  assert.equal(prompts.length, 1)
  assert.equal(files.length, 2)
  assert.deepEqual(
    files.map((f) => f.length),
    [String(data.length), "0"]
  )
  assert.equal(files[0].data.equals(data), true)
  assert.equal(files[1].data.length, 0)
  const [prompt] = prompts
  assert.equal(prompt.text, "")
  assert.equal(prompt.messageId, page.ticket)
  assert.deepEqual(
    prompt.attachments.map((a) => a.fileId),
    files.map((f) => f.record.id)
  )
  assert.equal(JSON.stringify(prompt).includes(root), false)
  detail.items.push({
    ...detail.items[0],
    id: randomUUID(),
    sequence: 3,
    messageId: prompt.messageId,
    text: "",
    attachments: prompt.attachments
  })
  mirrorTranscript(detail)
  detail.eventCursor++
  const echo = await client.open(sessionId)
  assert.equal(echo.confirmed, page.ticket)
  assert.deepEqual(
    echo.lines.at(-1).files.map((f) => f.name),
    ["change & test 🌱.txt", "change & test 🌱.txt"]
  )
})

test("read-only selection stays local and machine replacement after uploading blocks the prompt", async (t) => {
  const { root, files, prompts } = await localServer(t)
  const path = join(root, "replace.txt")
  await writeFile(path, "sample")
  const read = await worktree(root)
  t.after(() => read.close())
  const selected = await attach(read, path)
  await assert.rejects(read.files.upload([selected]))
  assert.equal(files.length, 0)
  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  const { ticket } = await client.open(sessionId)
  const id = await attach(client, path)
  const line =
    "@send:" + JSON.stringify({ ticket, session: sessionId, text: "", files: [id], retry: false })
  assert.equal((await submission(line, client.submit)).delivery, "blocked")
  assert.equal(files.length, 1)
  assert.deepEqual(prompts, [])
})

async function botServer(t, routes = {}) {
  const server = await localServer(t, { routes })
  const { root, pages } = server
  const navigation = pages.get("/v1/navigation")
  navigation.projects[0].isBot = true
  const bot = {
    id: "alder",
    name: "Alder",
    sessionId,
    workspaceId: "workspace",
    projectId: "project",
    serverId: "local",
    createdAt,
    isArchived: false,
    rootPath: root
  }
  const history = { messages: [], hasMore: false, working: false }
  pages.set("/v1/bots", [bot])
  pages.set("/v1/sync/bot-sections", { namespace: "bot-sections", entries: [] })
  pages.set("/v1/sessions/" + sessionId + "/conversation", history)
  pages.set("/v1/sessions/" + sessionId + "/transcript", { items: [] })
  return { ...server, route: "bot:alder", history }
}

async function botDraft(t, { root, route }) {
  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  assert.equal(client.snapshot.workspaces.length, 0)
  await client.open("@bots")
  const { ticket } = await client.open(route)
  assert.ok(ticket)
  const path = join(root, "spec.txt")
  await writeFile(path, "data")
  const file = await attach(client, path)
  const line =
    "@send:" + JSON.stringify({ session: route, ticket, text: "", files: [file], retry: false })
  return { client, ticket, line }
}

test("a live bot uses the worktree bridge and verifies its file-only echo without a second upload", async (t) => {
  const server = await botServer(t)
  const { root, files, prompts, route, history } = server
  const read = await worktree(root)
  t.after(() => read.close())
  assert.equal(read.submit, undefined)
  await read.open("@bots")
  const draft = await read.open(route)
  assert.ok(draft.bot_scope)
  assert.equal(draft.ticket, undefined)

  const { client, ticket, line } = await botDraft(t, server)
  for (let i = 0; i < 2; i++)
    assert.equal((await submission(line, client.submit)).delivery, "accepted")
  assert.equal(files.length, 1)
  assert.equal(prompts.length, 1)
  const [body] = prompts
  assert.equal(body.messageId, ticket)
  assert.equal(body.clientActionId, ticket)
  assert.equal(body.delivery, undefined)
  assert.equal(body.attachments[0].fileId, files[0].record.id)
  history.messages.push({
    id: ticket,
    sessionId,
    sender: "user",
    text: "",
    createdAt,
    attachments: body.attachments,
    sequence: 1
  })
  const next = await client.open(route)
  assert.equal(next.confirmed, ticket)
  assert.ok(next.ticket && next.ticket !== ticket)
  assert.equal((await submission(line, client.submit)).delivery, "blocked")
  assert.equal(prompts.length, 1)
})

test("a bot draft reuploads a file rejected as missing on the first send", async (t) => {
  const routes = {}
  const server = await botServer(t, routes)
  const { files, prompts, route } = server
  const path = "POST /v1/sessions/" + sessionId + "/prompt"
  routes[path] = (body) => {
    prompts.push(body)
    return { status: 422, body: { error: "Unknown attachment file: " + files[0].record.id } }
  }
  const { client, ticket, line } = await botDraft(t, server)

  const first = await submission(line, client.submit)
  assert.equal(files.length, 1)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].attachments[0].fileId, files[0].record.id)
  assert.equal(first.delivery, "blocked")

  delete routes[path]
  const restored = await client.open(route)
  assert.equal(restored.ticket, ticket)
  assert.equal((await submission(line, client.submit)).delivery, "accepted")
  assert.equal(files.length, 2)
  assert.deepEqual(files[1].data, files[0].data)
  assert.notEqual(files[1].record.id, files[0].record.id)
  assert.equal(prompts.length, 2)
  assert.equal(prompts[1].attachments[0].fileId, files[1].record.id)
  for (const prompt of prompts) {
    assert.equal(prompt.messageId, ticket)
    assert.equal(prompt.clientActionId, ticket)
  }
})
