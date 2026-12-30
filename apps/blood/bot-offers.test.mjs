import assert from "node:assert/strict"
import { mkdir, rename } from "node:fs/promises"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { botOfferFixture as fixture } from "./bot-offer-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { localSession } from "./mac/session.mjs"
import { attachments, duringUpload, fileIds } from "./prompt-fixture.mjs"
import { submission } from "./reader.mjs"

const route = "bot:fern"
function request(ticket, text = "Same message") {
  return { session: route, ticket, text, retry: false }
}

function receipt({ ticket }) {
  return { ticket, result: "confirmed" }
}

test("eight stable tickets allow consecutive identical sends and out-of-order echoes", async (t) => {
  const { home, fresh, submit, posts, echo } = await fixture(t)
  const slots = home.bot_slots
  assert.equal(new Set(slots).size, 8)
  assert.equal(home.ticket, slots[0])
  assert.deepEqual((await fresh()).bot_slots, slots)
  const requests = slots.map((ticket) => request(ticket))
  for (const input of requests) assert.equal(await submit(input), "accepted")
  const full = await fresh()
  assert.equal(full.ticket, undefined)
  assert.deepEqual(full.bot_slots, [])
  assert.deepEqual(
    posts.map((body) => body.clientActionId),
    slots
  )

  echo(requests[4])
  const partial = await fresh()
  assert.deepEqual(partial.receipts, [receipt(requests[4])])
  assert.equal(partial.ticket, undefined)
  assert.equal(partial.bot_slots.length, 1)
  assert.ok(!slots.includes(partial.bot_slots[0]))
  assert.equal(await submit(requests[4]), "blocked")
  assert.equal(await submit(requests[0]), "accepted")
  assert.equal(posts.length, 8)
  for (const input of requests) if (input !== requests[4]) echo(input)
  const done = await fresh()
  assert.equal(done.ticket, partial.bot_slots[0])
  assert.equal(done.bot_slots.length, 8)
  assert.deepEqual(new Set(done.receipts.map((item) => item.ticket)), new Set(slots))
})

test("refresh keeps a lost file submission independent of later receipts and retries", async (t) => {
  const { home, fresh, submit, posts, files, echo, transport, directory } = await fixture(t)
  const [a, b, c] = home.bot_slots
  const first = { ...request(a), files: fileIds }
  const second = request(b)
  const ack = transport.receipt
  transport.receipt = () => undefined
  assert.equal(await submit(first), "unknown")
  transport.receipt = ack
  assert.equal(await submit(second), "accepted")
  echo(second)
  await directory.load()
  const refresh = await fresh()
  assert.deepEqual(refresh.receipts, [receipt(second)])
  assert.equal(refresh.bot_slots[0], c)
  const retry = { ...first, retry: true }
  assert.equal(await submit({ ...retry, files: fileIds.toReversed() }), "blocked")
  assert.equal(await submit({ ...retry, text: "Different" }), "blocked")
  assert.equal(await submit(first), "unknown")
  assert.equal(await submit(retry), "accepted")
  assert.deepEqual(files.uploads, [fileIds])
  assert.equal(posts.length, 3)
  assert.equal(posts[2], posts[0])
  echo(first, { attachments })
  const done = await fresh()
  assert.equal(done.confirmed, a)
  assert.deepEqual(done.receipts, [receipt(second), receipt(first)])
})

test("dismissal is local, scoped, final and cannot interrupt an upload", async (t) => {
  const { delivery, home, fresh, submit, posts, reads, files, dismiss, echo } = await fixture(t)
  const [a, b, c] = home.bot_slots
  const first = { ...request(a), files: fileIds }
  const second = request(b)
  const result = await duringUpload(
    files,
    () => submit(first),
    async () => {
      assert.equal(dismiss(a), false)
      assert.equal(await submit(first), "pending")
      assert.equal(await submit(second), "accepted")
      assert.deepEqual((await fresh()).bot_slots, home.bot_slots.slice(2))
    }
  )
  assert.equal(result, "accepted")
  const count = reads.length
  assert.equal(delivery.dismissBot("bot:other", a, home.bot_scope), false)
  assert.equal(delivery.dismissBot(route, a, "other"), false)
  assert.equal(dismiss(a), true)
  assert.equal(dismiss(a), false)
  assert.equal(dismiss(c), true)
  assert.equal(await submit(first), "blocked")
  assert.equal(await submit(request(c)), "blocked")
  assert.equal(reads.length, count)
  assert.equal(posts.length, 2)
  echo(first, { attachments })
  echo(second)
  const next = await fresh()
  assert.deepEqual(next.receipts, [receipt(second)])
  assert.equal(dismiss(b), false)
  assert.ok(next.bot_slots.every((ticket) => ![a, b, c].includes(ticket)))
})

test("conflicting content withholds slots while an independent exact echo still settles", async (t) => {
  const { home, fresh, submit, echo, transport, posts, conversation } = await fixture(t)
  const first = request(home.ticket)
  const second = request(home.bot_slots[1])
  transport.receipt = () => undefined
  assert.equal(await submit(first), "unknown")
  assert.equal(await submit(second), "unknown")
  echo(first, { text: "Changed" })
  echo(second)
  const conflict = await fresh()
  assert.equal(conflict.ticket, undefined)
  assert.equal(conflict.bot_slots, undefined)
  assert.deepEqual(conflict.receipts, [receipt(second)])
  assert.equal(await submit({ ...first, retry: true }), "unknown")
  assert.equal(await submit({ ...second, retry: true }), "blocked")
  assert.equal(posts.length, 2)
  conversation.messages[1].text = first.text
  assert.deepEqual((await fresh()).receipts, [receipt(second), receipt(first)])
})

test("verified queue evidence after a lost receipt prevents a later duplicate", async (t) => {
  const { home, fresh, submit, posts, transport, queue, session, echo } = await fixture(t)
  transport.receipt = () => undefined
  const input = request(home.ticket)
  assert.equal(await submit(input), "unknown")
  queue.push({ sessionId: session.id, id: input.ticket, text: input.text })
  const waiting = await fresh()
  assert.deepEqual(waiting.receipts, [])
  assert.equal(waiting.ticket, undefined)
  queue.pop()
  assert.equal(await submit({ ...input, retry: true }), "accepted")
  assert.equal(posts.length, 1)
  echo(input)
  assert.deepEqual((await fresh()).receipts, [receipt(input)])
})

test("a blocked send can use a freshly verified slot after the final account check", async (t) => {
  const { home, fresh, submit, posts, transport, page } = await fixture(t)
  const account = page.session.harnessAccountId
  transport.beforePost = () => (page.session.harnessAccountId = "foreign")
  assert.equal(await submit(request(home.ticket)), "blocked")
  assert.equal((await fresh()).bot_slots, undefined)
  assert.deepEqual(posts, [])
  page.session.harnessAccountId = account
  transport.beforePost = undefined
  const next = await fresh()
  assert.equal(await submit(request(next.ticket, "Revised")), "accepted")
  assert.equal(posts[0].text, "Revised")
})

test("transient malformed snapshots and model changes cannot lose a published retry", async (t) => {
  const { home, submit, fresh, page, session, posts, transport } = await fixture(t)
  const first = request(home.ticket)
  transport.receipt = () => undefined
  assert.equal(await submit(first), "unknown")
  for (const row of [page.session, session]) {
    const account = row.harnessAccountId
    for (const value of [undefined, "", "wrong", 4]) {
      row.harnessAccountId = value
      assert.equal((await fresh()).bot_slots, undefined)
    }
    row.harnessAccountId = account
  }
  const settings = session.configSelections
  page.session.configSelections = session.configSelections = { model: "changed" }
  const changed = await fresh()
  assert.equal(changed.bot_slots, undefined)
  const retry = { ...first, retry: true }
  assert.equal(await submit(retry), "unknown")
  assert.equal(posts.length, 1)
  page.session.configSelections = session.configSelections = settings
  assert.equal((await fresh()).ticket, undefined)
  assert.equal(await submit(retry), "unknown")
  assert.equal(posts[1], posts[0])
})

test("a replacement directory cannot inherit an existing checkout's offers", async (t) => {
  const { path, home, fresh, submit, posts, transport, dismiss } = await fixture(t)
  const first = request(home.ticket)
  transport.receipt = () => undefined
  assert.equal(await submit(first), "unknown")
  await rename(path, path + "-old")
  await mkdir(path)
  assert.equal((await fresh()).bot_slots, undefined)
  assert.equal(await submit({ ...first, retry: true }), "blocked")
  assert.equal(await submit(request(home.bot_slots[1])), "blocked")
  const replacement = await fresh()
  assert.equal(replacement.bot_slots.length, 8)
  assert.ok(replacement.bot_slots.every((id) => !home.bot_slots.includes(id)))
  assert.ok(replacement.bot_retired.includes(first.ticket))
  assert.equal(dismiss(first.ticket), true)
  assert.equal(dismiss(first.ticket), false)
  assert.equal(await submit({ ...first, retry: true }), "blocked")
  assert.equal(posts.length, 1)
})

test("only the last 32 confirmed tickets survive, isolated from a replacement editor", async (t) => {
  const { home, fresh, submit, echo, conversation, session, page, directory } = await fixture(t)
  let reply = home
  const sent = []
  for (let i = 0; i < 34; i++) {
    const input = request(reply.ticket, "Message " + i)
    assert.equal(await submit(input), "accepted")
    sent.push(receipt(input))
    echo(input, { sequence: i + 2 })
    if (conversation.messages.length > 32) {
      conversation.hasMore = true
      conversation.messages.shift()
    }
    reply = await fresh()
  }
  assert.deepEqual(reply.receipts, sent.slice(-32))
  const unused = reply.bot_slots
  session.createdAt = page.session.createdAt = "2026-11-11T12:34:56.000Z"
  await directory.load()
  const next = await fresh()
  assert.notEqual(next.bot_scope, home.bot_scope)
  assert.deepEqual(next.receipts, [])
  assert.equal(next.confirmed, undefined)
  for (const ticket of unused) assert.equal(await submit(request(ticket)), "blocked")
})

test("one history read resolves multiple independent tickets behind a full page", async (t) => {
  const { home, fresh, submit, echo, reads, pages, prefix, conversation } = await fixture(t)
  const first = request(home.ticket, "First")
  const second = request(home.bot_slots[1], "Second")
  assert.equal(await submit(first), "accepted")
  assert.equal(await submit(second), "accepted")
  echo(first)
  echo(second)
  const older = prefix + "/conversation?limit=32&before=4"
  pages.set(older, structuredClone(conversation))
  const [welcome] = conversation.messages
  conversation.messages = Array.from({ length: 32 }, (_, index) => ({
    ...welcome,
    id: "answer-" + index,
    sequence: index + 4
  }))
  conversation.hasMore = true
  const next = await fresh()
  assert.deepEqual(next.receipts, [receipt(first), receipt(second)])
  assert.equal(reads.filter((read) => "/v1/" + read === older).length, 1)
})

test("an unknown ticket is retired by local dismissal and cannot be revived by a late echo", async (t) => {
  const { home, fresh, submit, echo, posts, transport, dismiss } = await fixture(t)
  const input = request(home.ticket)
  transport.receipt = () => undefined
  assert.equal(await submit(input), "unknown")
  assert.equal(dismiss(input.ticket), true)
  assert.equal(await submit({ ...input, retry: true }), "blocked")
  echo(input)
  const next = await fresh()
  assert.deepEqual(next.receipts, [])
  assert.equal(next.ticket, home.bot_slots[1])
  assert.equal(posts.length, 1)
})

test("a verified new account takes no tickets or receipts from the previous account", async (t) => {
  const { home, fresh, submit, echo, session, page, transport, posts, dismiss } = await fixture(t)
  const first = request(home.ticket)
  const second = request(home.bot_slots[1])
  assert.equal(await submit(first), "accepted")
  echo(first)
  assert.deepEqual((await fresh()).receipts, [receipt(first)])
  transport.receipt = () => undefined
  assert.equal(await submit(second), "unknown")
  session.harnessAccountId = page.session.harnessAccountId = "next"
  echo(second)
  const replaced = await fresh()
  assert.equal(replaced.bot_slots, undefined)
  assert.equal(replaced.confirmed, undefined)
  assert.equal(await submit({ ...second, retry: true }), "blocked")
  const current = await fresh()
  assert.ok(current.bot_slots.every((ticket) => !home.bot_slots.includes(ticket)))
  assert.deepEqual(current.receipts, [])
  assert.ok(current.bot_retired.includes(second.ticket))
  assert.equal(dismiss(second.ticket), true)
  assert.equal((await fresh()).bot_retired.includes(second.ticket), false)
  assert.equal(await submit({ ...second, retry: true }), "blocked")
  assert.equal(posts.length, 2)
})

test(
  "the managed reader posts a second prompt while the first receipt is lost",
  { skip: process.platform === "win32" },
  async (t) => {
    const setup = botSetup()
    const { routes, session, conversation } = setup
    const server = await managedServer(t, { routes })
    setup.register(server.pages)
    await registerSession(setup, server.pages, server.root)
    const client = await localSession(server.home, "interactive", {
      aliases: { fileNames: {}, fileExtensions: {} },
      icons: {},
      harnesses: [],
      artwork: []
    })
    t.after(() => client.callbacks.close())
    const posts = []
    const path = "POST /v1/sessions/" + session.id + "/prompt"
    routes[path] = (body) => {
      posts.push(body)
      if (posts.length === 1) return { disconnect: true }
      return {
        status: 202,
        body: {
          accepted: true,
          sessionId: session.id,
          queueItemId: body.messageId,
          delivered: "queued"
        }
      }
    }
    const send = (input) => submission("@send:" + JSON.stringify(input), client.callbacks.submit)
    await client.open("@bots")
    const home = await client.open(route)
    const first = request(home.ticket, "One")
    const second = request(home.bot_slots[1], "Two")
    assert.equal((await send(first)).delivery, "unknown")
    assert.equal((await send(second)).delivery, "accepted")
    assert.deepEqual(
      posts,
      [first, second].map(({ ticket, text }) => ({
        text,
        messageId: ticket,
        clientActionId: ticket
      }))
    )
    const pending = await client.open(route)
    assert.deepEqual(pending.bot_slots, home.bot_slots.slice(2))
    const [welcome] = conversation.messages
    conversation.messages.push({
      ...welcome,
      id: first.ticket,
      sender: "user",
      text: first.text,
      sequence: 2
    })
    assert.equal((await send({ ...first, retry: true })).delivery, "accepted")
    const partial = await client.open(route)
    assert.deepEqual(partial.receipts, [receipt(first)])
    assert.equal(partial.ticket, undefined)
    assert.deepEqual(
      server.requests.filter((line) => !line.startsWith("GET ")),
      [path, path]
    )
  }
)

test("a foreground read cannot restore a ticket dismissed during reconciliation", async (t) => {
  const { home, submit, echo, fresh, dismiss, transport, session } = await fixture(t)
  const input = request(home.ticket)
  assert.equal(await submit(input), "accepted")
  echo(input)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  transport.beforeRead = (key) => {
    if (key !== "sessions/" + session.id) return undefined
    entered.resolve()
    return release.promise
  }
  const refresh = fresh()
  try {
    await Promise.race([entered.promise, refresh])
    assert.equal(dismiss(input.ticket), true)
  } finally {
    release.resolve()
  }
  const reply = await refresh
  assert.deepEqual(reply.receipts, [])
  assert.ok(!reply.bot_slots.includes(input.ticket))
  assert.equal(await submit(input), "blocked")
})

test("malformed or foreign queue rows withhold offers and block fresh sends", async (t) => {
  const { home, fresh, queue, page, submit, posts } = await fixture(t)
  for (const rows of [queue, page.promptQueue]) {
    for (const row of [null, {}, { id: "other", sessionId: "foreign", text: "Foreign" }]) {
      rows.push(row)
      assert.equal((await fresh()).bot_slots, undefined)
      assert.equal(await submit(request(home.ticket)), "blocked")
      rows.pop()
    }
  }
  assert.equal(posts.length, 0)
  assert.equal(await submit(request((await fresh()).ticket)), "accepted")
})

test("a matching bot echo survives a model change without a second submission", async (t) => {
  const { home, fresh, submit, page, session, echo, posts } = await fixture(t)
  const first = request(home.ticket)
  assert.equal(await submit(first), "accepted")
  page.session.configSelections = session.configSelections = { model: "changed" }
  echo(first)
  const reply = await fresh()
  assert.deepEqual(reply.receipts, [receipt(first)])
  assert.equal(reply.bot_slots.length, 8)
  assert.ok(reply.bot_slots.every((ticket) => !home.bot_slots.includes(ticket)))
  assert.equal(await submit({ ...first, retry: true }), "blocked")
  assert.equal(posts.length, 1)
})

test("a new model can send while still awaiting the previous bot message", async (t) => {
  const { home, fresh, submit, transport, page, session, echo, posts } = await fixture(t)
  const first = request(home.ticket)
  transport.receipt = () => undefined
  assert.equal(await submit(first), "unknown")
  page.session.configSelections = session.configSelections = { model: "changed" }
  assert.equal((await fresh()).bot_slots, undefined)
  const next = await fresh()
  assert.equal(next.bot_slots.length, 7)
  assert.equal(await submit({ ...first, retry: true }), "unknown")
  assert.equal(posts.length, 1)
  assert.equal(await submit(request(next.bot_slots[0], "Next")), "unknown")
  echo(first)
  assert.deepEqual((await fresh()).receipts, [receipt(first)])
  assert.equal(posts.length, 2)
})

test("a literal slash message can go to a bot without admitting control markup or quotes", async (t) => {
  const { home, submit, posts } = await fixture(t)
  const reset = request(home.ticket, "/reset")
  for (const line of [
    "/reset \u0000",
    "/reset <codevisor-event>",
    "<codevisor-quote>",
    "/reset " + "z".repeat(24001)
  ]) {
    assert.equal(await submit({ ...reset, text: line }), "blocked")
  }
  assert.equal(await submit({ ...reset, quotes: [{}] }), "blocked")
  assert.equal(await submit(reset), "accepted")
  assert.deepEqual(posts, [{ clientActionId: home.ticket, messageId: home.ticket, text: "/reset" }])
})
