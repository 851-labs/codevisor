import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { botDirectory } from "./bots.mjs"
import { Delivery } from "./delivery.mjs"
import { attachments, duringUpload, fileIds, stagedFiles } from "./prompt-fixture.mjs"
import { submission } from "./reader.mjs"

const info = { kind: "local", id: "machine", machineId: "verified" }
const createdAt = "2026-10-18T09:00:01.000Z"
const owner = { serverId: info.id, projectId: "project", workspaceId: "workspace", createdAt }
const chat = "sessions/chat"
const route = "bot:garden"

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "blood-bot-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, "garden")
  mkdirSync(path)
  const bot = {
    ...owner,
    id: "garden",
    name: "Garden",
    isArchived: false,
    sessionId: "chat",
    rootPath: path
  }
  const project = {
    id: "project",
    isBot: true,
    createdAt,
    locations: [{ projectId: "project", serverId: info.id, folderPath: path }]
  }
  const workspace = {
    ...owner,
    id: "workspace",
    mainSessionId: "chat",
    isArchived: false,
    rootDirectory: path,
    defaultCheckoutId: "checkout"
  }
  const checkout = { ...owner, id: "checkout", path }
  const session = {
    ...owner,
    id: "chat",
    harnessId: "codex",
    harnessAccountId: "local",
    agentSessionId: "active",
    origin: "codevisor",
    checkoutId: "checkout",
    cwd: path,
    configSelections: { model: "model" },
    sidebarState: "inProgress"
  }
  const pane = {
    id: "pane",
    workspaceId: "workspace",
    resourceKind: "session",
    resourceId: "chat",
    providerId: "codevisor",
    paneType: "chat",
    checkoutId: "checkout",
    createdAt
  }
  const navigation = {
    projects: [project],
    workspaces: [workspace],
    sessions: [session],
    checkouts: [checkout],
    panes: [pane]
  }
  const detail = {
    session: structuredClone(session),
    items: [],
    conversation: [],
    promptQueue: [],
    hasNewer: false
  }
  const queue = []
  const page = { messages: [message(1)], working: true, hasMore: false }
  const data = {
    navigation,
    bots: [bot],
    "sync/bot-sections": { namespace: "bot-sections", entries: [] },
    [chat]: detail,
    [chat + "/queue"]: queue,
    [chat + "/transcript?limit=32"]: { items: [] },
    [chat + "/conversation?limit=32"]: page
  }
  const files = stagedFiles()
  const posts = []
  const transport = {
    ack: (id, body) => ({
      accepted: true,
      sessionId: id,
      queueItemId: body.messageId,
      delivered: "queued"
    })
  }
  const delivery = new Delivery({
    files,
    check: () => assert.fail("bot messages must not resolve as ordinary chats"),
    async post(id, body) {
      posts.push({ id, body })
      return transport.ack(id, body)
    }
  })
  const get = async (key) => {
    assert.ok(Object.hasOwn(data, key), "Unexpected read " + key)
    return structuredClone(data[key])
  }
  const directory = botDirectory(info, get, delivery)
  const submit = delivery.submit.bind(delivery)
  const fresh = () => directory.open(route)
  const request = async () => {
    await directory.load()
    const reply = await fresh()
    assert.ok(reply.ticket)
    return { session: route, ticket: reply.ticket, text: "First line\n  second.", retry: false }
  }
  return {
    request,
    fresh,
    submit,
    directory,
    files,
    posts,
    detail,
    navigation,
    page,
    pane,
    bot,
    checkout,
    session,
    workspace,
    project,
    queue,
    data,
    transport
  }
}

function message(sequence, fields = {}) {
  return {
    id: "message-" + sequence,
    sequence,
    sessionId: "chat",
    sender: "bot",
    text: "Hello",
    createdAt,
    ...fields
  }
}

function user(sequence, request, files) {
  return message(sequence, {
    id: request.ticket,
    sender: "user",
    text: request.text,
    ...(files ? { attachments: files } : {})
  })
}

test("bot sends retain the 8 KiB UTF-8 limit", async (t) => {
  const { request, submit, posts } = fixture(t)
  const prompt = await request()
  const text = "🌱".repeat(2048)
  assert.equal(await submit({ ...prompt, text: text + "!" }), "blocked")
  assert.equal(posts.length, 0)
  assert.equal(await submit({ ...prompt, text }), "accepted")
  assert.equal(posts[0].body.text, text)
})

test("a working bot accepts one focused submit with no steer override, then confirms the exact user row", async (t) => {
  const { request, posts, page, submit, fresh } = fixture(t)
  const first = await request()
  const line = "@send:" + JSON.stringify(first)
  const { ticket, text } = first
  const response = await submission(line, submit)
  assert.deepEqual(response, { route: "@send", ok: true, ticket, delivery: "accepted" })
  assert.equal((await submission(line, submit)).delivery, "accepted")
  assert.deepEqual(posts, [
    { id: "chat", body: { text, messageId: ticket, clientActionId: ticket } }
  ])
  assert.equal((await fresh()).ticket, undefined)
  page.messages.push(user(2, first))
  const next = await fresh()
  assert.equal(next.confirmed, ticket)
  assert.ok(next.ticket && next.ticket !== ticket)
  assert.equal(await submit(first), "blocked")
  assert.equal(posts.length, 1)
})

test("bot tickets cannot be redirected to a session, another home, roster, thread or thread cursor", async (t) => {
  const { request, submit, posts } = fixture(t)
  const first = await request()
  for (const session of ["chat", "bot:other", "bot:Garden"])
    assert.equal(await submit({ ...first, session }), "blocked")
  for (const session of ["@bots", "bot:", "bot:garden:t", "bot:garden:t:3", "bot:../other"]) {
    const result = await submission("@send:" + JSON.stringify({ ...first, session }), submit)
    assert.equal(result.ok, false)
  }
  assert.equal(posts.length, 0)
})

test("unknown delivery walks past a full page of replies before allowing retry", async (t) => {
  const { request, submit, transport, posts, page, data, fresh } = fixture(t)
  const first = await request()
  transport.ack = () => {
    throw new Error("lost reply")
  }
  assert.equal(await submit(first), "unknown")
  page.messages = Array.from({ length: 32 }, (_, i) => message(i + 3))
  page.hasMore = true
  data[chat + "/conversation?limit=32&before=3"] = {
    messages: [message(1), user(2, first)],
    hasMore: false,
    working: false
  }
  assert.equal(await submit({ ...first, retry: true }), "accepted")
  assert.equal((await fresh()).confirmed, first.ticket)
  assert.equal(posts.length, 1)
})

test("a lost receipt with queued input or a recent transcript echo suppresses another POST", async (t) => {
  for (const where of ["queue", "detail"]) {
    const { request, submit, queue, detail, transport, posts } = fixture(t)
    const input = await request()
    transport.ack = () => ({ accepted: true, sessionId: "wrong" })
    assert.equal(await submit(input), "unknown")
    const row = { sessionId: "chat", text: input.text, role: "user" }
    if (where === "queue") queue.push({ ...row, id: input.ticket })
    else detail.items.push({ ...row, messageId: input.ticket, id: "confirmed" })
    assert.equal(await submit({ ...input, retry: true }), "accepted")
    assert.equal(posts.length, 1)
  }
})

test("a retry reuses the same file receipts, message identity and action identity", async (t) => {
  const { request, submit, transport, files, posts, page, fresh } = fixture(t)
  page.messages = []
  const input = { ...(await request()), text: "", files: fileIds }
  const ack = transport.ack
  transport.ack = () => undefined
  assert.equal(await submit(input), "unknown")
  const retry = { ...input, retry: true }
  assert.equal(await submit({ ...retry, files: fileIds.toReversed() }), "blocked")
  assert.equal(await submit({ ...retry, text: "edited" }), "blocked")
  transport.ack = ack
  assert.equal(await submit(retry), "accepted")
  assert.deepEqual(files.uploads, [fileIds])
  assert.equal(posts.length, 2)
  assert.equal(posts[0].body, posts[1].body)
  assert.deepEqual(posts[0].body.attachments, attachments)
  page.messages.push(user(1, input, attachments))
  assert.equal((await fresh()).confirmed, input.ticket)
})

test("a contradictory or incomplete conversation never counts as missing on retry", async (t) => {
  const { request, submit, transport, page, posts } = fixture(t)
  const input = await request()
  transport.ack = () => undefined
  assert.equal(await submit(input), "unknown")
  const retry = { ...input, retry: true }
  page.messages.push(user(2, { ...input, text: "another message" }))
  assert.equal(await submit(retry), "unknown")
  page.messages = [message(3)]
  assert.equal(await submit(retry), "unknown")
  assert.equal(posts.length, 1)
})

test("navigation refreshes retain pending state while replacing a bot retires its ticket", async (t) => {
  const { request, submit, directory, session, transport, posts, fresh } = fixture(t)
  const input = await request()
  transport.ack = () => undefined
  assert.equal(await submit(input), "unknown")
  await directory.load()
  const same = await fresh()
  assert.equal(same.ticket, undefined)
  session.createdAt = "2026-10-20T10:00:00Z"
  await directory.load()
  const next = await fresh()
  assert.notEqual(next.bot_scope, same.bot_scope)
  assert.ok(next.ticket)
  assert.equal(await submit({ ...input, retry: true }), "blocked")
  assert.equal(posts.length, 1)
})

test("an in-flight upload cannot follow a replacement checkout or duplicate submission", async (t) => {
  const { request, submit, files, checkout, posts } = fixture(t)
  const input = { ...(await request()), files: fileIds }
  const result = await duringUpload(
    files,
    () => submit(input),
    async () => {
      assert.equal(await submit(input), "pending")
      renameSync(checkout.path, checkout.path + "-old")
      mkdirSync(checkout.path)
    }
  )
  assert.equal(result, "blocked")
  assert.equal(posts.length, 0)
})

test("target and approval changes before sending block uploads and prompt dispatch", async (t) => {
  for (const mutate of [
    (s) => (s.bot.isArchived = true),
    (s) => (s.project.locations = []),
    (s) => (s.workspace.isArchived = true),
    (s) => (s.checkout.retiredAt = createdAt),
    (s) => (s.detail.session.pendingQuestion = {}),
    (s) => (s.detail.pendingPlanApproval = true),
    (s) => (s.detail.updateGate = {}),
    (s) => (s.session.configSelections = { model: "other" }),
    (s) => (s.session.harnessAccountId = "another"),
    (s) => (s.detail.session.harnessId = "other"),
    (s) => (s.pane.checkoutId = "other"),
    (s) => s.navigation.panes.push({ ...s.pane, id: "different" }),
    (s) => s.navigation.sessions.push({ ...s.session, id: "CHAT" })
  ]) {
    const state = fixture(t)
    const input = { ...(await state.request()), files: fileIds }
    mutate(state)
    assert.equal(await state.submit(input), "blocked", String(mutate))
    assert.deepEqual(state.files.uploads, [])
    assert.deepEqual(state.posts, [])
  }
})

test("a background refresh preserves an unsent ticket unless its account changes", async (t) => {
  const { request, session, detail, page, fresh, submit, posts } = fixture(t)
  const input = await request()
  page.messages.push(message(2))
  assert.equal((await fresh()).ticket, input.ticket)
  session.harnessAccountId = "different"
  detail.session.harnessAccountId = "different"
  const next = await fresh()
  assert.ok(next.ticket && next.ticket !== input.ticket)
  assert.equal(await submit(input), "blocked")
  assert.deepEqual(posts, [])
})
