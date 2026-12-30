import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { chat, messageId, select, sessionId } from "./delivery-fixture.mjs"
import { Delivery, plainPrompt } from "./delivery.mjs"
import { attachments, fileIds } from "./prompt-fixture.mjs"
import { submission } from "./reader.mjs"

const text = "  Review the changes.\n\tKeep the λ symbol.  "
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const atByteLimit = "é".repeat(12_000)
const lineLimit = 65536

deliveryTest("one POST uses the offered ticket and a separate action ID", async (fixture) => {
  const { request, submit, posts, checks } = fixture
  assert.equal(await submit(request), "accepted")
  assert.deepEqual(checks, [fixture.current.expected])
  assert.equal(posts.length, 1)
  const { clientActionId } = posts[0].body
  assert.match(clientActionId, uuid)
  assert.notEqual(clientActionId, request.ticket)
  assert.deepEqual(posts[0], {
    session: sessionId,
    body: { text, delivery: "queue", messageId: request.ticket, clientActionId }
  })

  assert.equal(await submit(request), "accepted")
  assert.equal(await submit({ ...request, retry: true }), "accepted")
  assert.equal(await submit({ ...request, text: text.trim() }), "blocked")
  assert.equal(checks.length, 1)
  assert.equal(posts.length, 1)
})

deliveryTest("a lost receipt reconciles the entire escaped prompt without reposting", async (f) => {
  const escaped = '"\\\n\t🌱'.repeat(3000)
  f.request.text = escaped
  assert.equal(Buffer.byteLength(escaped), 24_000)
  await loseReceipt(f)
  assert.equal(f.posts[0].body.text, escaped)
  echo(f, escaped)
  const reply = await submission(sendLine({ ...f.request, retry: true }), f.submit)
  assert.equal(reply.delivery, "accepted")
  assert.equal(f.posts.length, 1)
})

deliveryTest("an empty file list works without a file service", async (fixture) => {
  const { request, submit, posts, checks } = fixture
  assert.equal(await submit({ ...request, files: fileIds }), "blocked")
  assert.equal(await submit({ ...request, attachments }), "blocked")
  assert.equal(await submit({ ...request, files: [] }), "accepted")
  assert.equal(await submit(request), "accepted")
  assert.equal(checks.length, 1)
  assert.equal(posts.length, 1)
  assert.equal(Object.hasOwn(posts[0].body, "attachments"), false)
})

deliveryTest("an echo with files cannot confirm a text-only send", async (fixture) => {
  await loseReceipt(fixture)
  const retry = { ...fixture.request, retry: true }
  const item = echo(fixture)
  item.attachments = attachments
  assert.equal(await fixture.submit(retry), "unknown")
  assert.equal(fixture.offer(), undefined)
  item.attachments = null
  assert.equal(await fixture.submit(retry), "accepted")
  item.attachments = []
  assert.match(fixture.offer(), uuid)
  assert.equal(fixture.posts.length, 1)
})

for (const field of ["sessionId", "queueItemId"]) {
  deliveryTest("a wrong receipt " + field + " leaves delivery unknown", async (fixture) => {
    fixture.receipt[field] += "-other"
    assert.equal(await fixture.submit(fixture.request), "unknown")
    assert.equal(fixture.posts.length, 1)
  })
}

deliveryTest("retry after a lost receipt must reuse the text and both IDs", async (fixture) => {
  await loseReceipt(fixture)
  const retry = { ...fixture.request, retry: true }
  assert.equal(fixture.offer(), undefined)
  assert.equal(await fixture.submit(fixture.request), "unknown")
  assert.equal(await fixture.submit({ ...retry, text: text.trim() }), "blocked")
  assert.equal(fixture.checks.length, 1)
  assert.equal(fixture.posts.length, 1)

  assert.equal(await fixture.submit(retry), "accepted")
  assert.equal(fixture.checks.length, 2)
  assert.equal(fixture.posts.length, 2)
  assert.deepEqual(fixture.posts[1], fixture.posts[0])
})

deliveryTest("only a matching user echo permits a new offer after sending", async (fixture) => {
  assert.equal(await fixture.submit(fixture.request), "accepted")
  assert.equal(fixture.offer(), undefined)
  const item = echo(fixture)
  item.sentByAgentId = "agent"
  assert.equal(fixture.offer(), undefined)
  delete item.sentByAgentId
  item.text = "A different prompt"
  assert.equal(fixture.offer(), undefined)
  item.text = text
  const next = fixture.offer()
  assert.match(next, uuid)
  assert.notEqual(next, fixture.request.ticket)
})

deliveryTest(
  "a newer turn blocks resubmission even after the chat is idle again",
  async (fixture) => {
    await loseReceipt(fixture)
    const { items, conversation } = fixture.current.detail
    items.at(-1).id = "later"
    conversation.at(-1).id = "later"
    assert.equal(await fixture.submit({ ...fixture.request, retry: true }), "unknown")
    assert.equal(fixture.posts.length, 1)
  }
)

deliveryTest(
  "a matching earlier page can complete delivery after a missed receipt",
  async (fixture) => {
    await loseReceipt(fixture)
    const { detail, expected } = fixture.current
    const past = { sessionId, messageId: fixture.request.ticket, role: "user", text, sequence: 3 }
    const lookup = (fetch) =>
      fixture.delivery.reconcile(expected, { ...detail, nextBefore: "10" }, fetch)
    const older = (item, eventCursor = 14) => lookup(() => ({ items: [item], eventCursor }))
    for (const change of [
      { sessionId: "wrong" },
      { sequence: 2 },
      { sequence: 10 },
      { role: "assistant" },
      { text: "other" },
      { origin: "agent" }
    ])
      assert.equal(await older({ ...past, ...change }), undefined)
    assert.equal(await older(past, 10), undefined)
    assert.equal(await lookup(() => ({ eventCursor: 14, items: [past, past] })), undefined)
    assert.equal(fixture.offer(), undefined)
    const calls = []
    const ticket = await lookup((before) => {
      calls.push(before)
      if (before === 10)
        return { eventCursor: 12, nextBefore: "6", items: [{ sessionId, sequence: 6 }] }
      return { eventCursor: 13, items: [past] }
    })
    assert.deepEqual(calls, [10, 6])
    assert.equal(ticket, fixture.request.ticket)
    assert.equal(await fixture.submit({ ...fixture.request, retry: true }), "blocked")
    assert.notEqual(fixture.offer(), ticket)
    assert.equal(fixture.posts.length, 1)
  }
)

for (const [source, record] of [
  ["user echo", echo],
  ["queue entry", enqueue]
]) {
  deliveryTest("retry recognizes a " + source + " without posting again", async (fixture) => {
    await loseReceipt(fixture)
    record(fixture)
    assert.equal(await fixture.submit({ ...fixture.request, retry: true }), "accepted")
    assert.equal(await fixture.submit(fixture.request), "accepted")
    assert.equal(fixture.checks.length, 2)
    assert.equal(fixture.posts.length, 1)
  })

  deliveryTest("retry cannot claim a " + source + " with conflicting text", async (fixture) => {
    await loseReceipt(fixture)
    record(fixture, text.trim())
    assert.equal(await fixture.submit({ ...fixture.request, retry: true }), "unknown")
    assert.equal(fixture.checks.length, 2)
    assert.equal(fixture.posts.length, 1)
  })

  deliveryTest("a duplicate " + source + " cannot confirm a lost receipt", async (fixture) => {
    await loseReceipt(fixture)
    record(fixture)
    record(fixture)
    assert.equal(await fixture.submit({ ...fixture.request, retry: true }), "unknown")
    assert.equal(fixture.checks.length, 2)
    assert.equal(fixture.posts.length, 1)
  })
}

deliveryTest("recovery requires the exact queued session ID", async (fixture) => {
  await loseReceipt(fixture)
  const id = fixture.request.ticket
  fixture.current.queue.push({ id, sessionId: sessionId.toUpperCase(), text })
  assert.equal(await fixture.submit({ ...fixture.request, retry: true }), "unknown")
  assert.equal(fixture.checks.length, 2)
  assert.equal(fixture.posts.length, 1)
})

deliveryTest("a failed check blocks the send without consuming the ticket", async (fixture) => {
  failOnce(fixture.transport, "check")
  assert.equal(await fixture.submit(fixture.request), "blocked")
  assert.equal(fixture.checks.length, 1)
  assert.deepEqual(fixture.posts, [])

  assert.equal(await fixture.submit(fixture.request), "accepted")
  assert.equal(fixture.checks.length, 2)
  assert.equal(fixture.posts.length, 1)
})

deliveryTest("an unavailable or occupied queue blocks a first send", async (fixture) => {
  fixture.current.queue = undefined
  assert.equal(await fixture.submit(fixture.request), "blocked")
  fixture.current.queue = [{ sessionId, id: fixture.request.ticket + "-other", text }]
  assert.equal(await fixture.submit(fixture.request), "blocked")
  fixture.current.queue = []
  enqueue(fixture)
  assert.equal(await fixture.submit(fixture.request), "blocked")
  assert.equal(fixture.checks.length, 3)
  assert.deepEqual(fixture.posts, [])
})

deliveryTest("unknown tickets and malformed first sends skip transport", async (fixture) => {
  const { request, submit } = fixture
  assert.equal(await submit(null), "blocked")
  assert.equal(await submit({ ...request, ticket: request.ticket + "-other" }), "blocked")
  assert.equal(await submit({ ...request, session: sessionId.toUpperCase() }), "blocked")
  assert.equal(await submit({ ...request, retry: undefined }), "blocked")
  assert.equal(await submit({ ...request, retry: true }), "blocked")
  assert.deepEqual(fixture.checks, [])
  assert.deepEqual(fixture.posts, [])
})

deliveryTest("a newer read of the same chat supersedes the unused ticket", async (fixture) => {
  const ticket = fixture.offer()
  assert.match(ticket, uuid)
  assert.notEqual(ticket, fixture.request.ticket)
  assert.equal(await fixture.submit(fixture.request), "blocked")
  assert.deepEqual(fixture.checks, [])
  assert.deepEqual(fixture.posts, [])

  fixture.receipt.queueItemId = ticket
  assert.equal(await fixture.submit({ ...fixture.request, ticket }), "accepted")
  assert.equal(fixture.posts.length, 1)
  assert.equal(fixture.posts[0].body.messageId, ticket)
})

deliveryTest("an ineligible read revokes the previous unused ticket", async (fixture) => {
  fixture.current.detail.hasNewer = true
  assert.equal(fixture.offer(), undefined)
  fixture.current.detail.hasNewer = false
  assert.equal(await fixture.submit(fixture.request), "blocked")
  assert.deepEqual(fixture.checks, [])
  assert.deepEqual(fixture.posts, [])
})

for (const [change, replace] of [
  ["a different valid model", (page) => select(page, "model", "gpt-5.3-codex")],
  ["a replacement checkout at the same path", replaceCheckout]
]) {
  deliveryTest(change + " during the check invalidates the offer", async (fixture) => {
    const result = await duringSubmission(fixture, "check", () => replace(fixture.current))
    assert.equal(result, "blocked")
    assert.equal(fixture.checks.length, 1)
    assert.deepEqual(fixture.posts, [])
    assert.match(fixture.offer(), uuid)
  })
}

for (const step of ["check", "post"]) {
  deliveryTest("a duplicate during " + step + " stays pending with one POST", async (fixture) => {
    const result = await duringSubmission(fixture, step, async () => {
      assert.equal(fixture.offer(), undefined)
      assert.equal(await fixture.submit(fixture.request), "pending")
      assert.equal(await fixture.submit({ ...fixture.request, retry: true }), "pending")
    })
    assert.equal(result, "accepted")
    assert.equal(fixture.checks.length, 1)
    assert.equal(fixture.posts.length, 1)
  })
}

test("plainPrompt allows multiline Unicode, ordinary paths and exactly 24,000 UTF-8 bytes", () => {
  for (const input of [text, "Look at /help", "/src/file.mjs", "🦐", atByteLimit]) {
    assert.equal(plainPrompt(input), true)
  }
})

deliveryTest("invalid prompt text is blocked before any check or POST", async (fixture) => {
  const invalid = [
    undefined,
    null,
    42,
    ["prompt"],
    "",
    " \t\n\u00a0",
    "broken \ud800",
    "\udc00 alone",
    atByteLimit + "x",
    "/help",
    " \n\t/run-task now",
    "before <Codevisor-Quote id='q'>",
    "after </CODEVISOR-event>",
    "a\0b",
    "a\rb",
    "a\u001bb",
    "a\u007fb",
    "a\u0085b"
  ]
  for (const input of invalid) {
    assert.equal(plainPrompt(input), false, JSON.stringify(input))
    const line = sendLine({ ...fixture.request, text: input })
    assert.deepEqual(await submission(line, fixture.submit), {
      route: "@send",
      ok: true,
      ticket: fixture.request.ticket,
      delivery: "blocked"
    })
  }
  assert.deepEqual(fixture.checks, [])
  assert.deepEqual(fixture.posts, [])
})

test("submission forwards one request and returns its ticket and delivery status", async () => {
  const request = { ...requestFor(messageId), retry: true }
  const encoded = sendLine(request)
  const line = encoded + " ".repeat(lineLimit - Buffer.byteLength(encoded))
  for (const delivery of ["accepted", "unknown", "blocked", "pending"]) {
    const calls = []
    const reply = await submission(line, async (decoded) => {
      calls.push(decoded)
      return delivery
    })
    assert.deepEqual(calls, [request])
    assert.deepEqual(reply, { route: "@send", ok: true, ticket: messageId, delivery })
  }
})

test("submission rejects malformed envelopes without invoking submit", async () => {
  const request = requestFor(messageId)
  const invalid = [
    "@post:" + JSON.stringify(request),
    "@send:{",
    "@send:null",
    sendLine({ ...request, text: "a" }).padEnd(lineLimit + 1),
    sendLine(request).padEnd(lineLimit),
    sendLine({ ...request, session: undefined }),
    sendLine({ ...request, session: "bad/session" }),
    sendLine({ ...request, ticket: "" }),
    sendLine({ ...request, ticket: "x".repeat(129) }),
    sendLine({ ...request, ticket: 1 }),
    sendLine({ ...request, retry: undefined }),
    sendLine({ ...request, retry: "false" })
  ]
  const calls = []
  for (const line of invalid) {
    const reply = await submission(line, (decoded) => {
      calls.push(decoded)
      return "accepted"
    })
    assert.deepEqual(reply, { route: "@send", ok: false })
  }
  assert.deepEqual(calls, [])
})

test("submission reports failure for unavailable, failed or unrecognized delivery", async () => {
  const line = sendLine(requestFor(messageId))
  const failed = { route: "@send", ok: false }
  assert.deepEqual(await submission(line), failed)
  assert.deepEqual(await submission(line, rejectClosed), failed)
  assert.deepEqual(await submission(line, () => "sent"), failed)
})

async function rejectClosed() {
  throw new Error("Chat closed")
}

function requestFor(ticket) {
  return { session: sessionId, ticket, text, retry: false }
}

function sendLine(request) {
  return "@send:" + JSON.stringify(request)
}

function deliveryTest(name, run) {
  test(name, async () => {
    const directory = mkdtempSync(join(tmpdir(), "blood-delivery-"))
    try {
      const root = join(realpathSync.native(directory), "checkout")
      mkdirSync(root)
      await run(offeredChat(root))
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
}

function offeredChat(root) {
  const current = { ...chat(root), queue: [] }
  const receipt = { accepted: true, sessionId, delivered: "queued" }
  const transport = {
    check: () => ({ navigation: current.navigation, page: current.detail, queue: current.queue }),
    post: () => receipt
  }
  const { delivery, checks, posts } = recordDelivery(transport)

  const offer = ({ expected, navigation, detail } = current) =>
    delivery.offer(expected, navigation, detail)
  const ticket = offer(chat(root))
  assert.match(ticket, uuid)
  receipt.queueItemId = ticket

  const request = requestFor(ticket)
  const submit = delivery.submit.bind(delivery)
  return { current, checks, posts, transport, receipt, request, offer, submit, delivery }
}

function recordDelivery(transport) {
  const checks = []
  const posts = []
  const delivery = new Delivery({
    check(route) {
      checks.push(route)
      return transport.check()
    },
    post(session, body) {
      posts.push({ session, body: structuredClone(body) })
      return transport.post()
    }
  })

  return { delivery, checks, posts }
}

async function loseReceipt(fixture) {
  failOnce(fixture.transport, "post")
  assert.equal(await fixture.submit(fixture.request), "unknown")
  assert.equal(fixture.posts.length, 1)
}

function failOnce(transport, step) {
  const respond = transport[step]
  transport[step] = async () => {
    transport[step] = respond
    throw new Error("No reply")
  }
}

function echo({ current, request }, content = text) {
  const { items, conversation } = current.detail
  const sequence = items.length
  const id = "echo-" + sequence
  const item = { ...items[0], sequence, id, messageId: request.ticket, text: content }
  items.at(-1).sequence++
  items.splice(-1, 0, item)
  conversation.splice(-1, 0, { ...conversation[0], id, text: content })
  return item
}

function enqueue({ current, request }, content = text) {
  current.queue.push({ id: request.ticket, sessionId, text: content })
}

function replaceCheckout({ expected }) {
  renameSync(expected.root, expected.root + "-original")
  mkdirSync(expected.root)
}

async function duringSubmission(fixture, step, run) {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const respond = fixture.transport[step]
  fixture.transport[step] = async () => {
    fixture.transport[step] = respond
    entered.resolve(step)
    await release.promise
    return respond()
  }

  const sending = fixture.submit(fixture.request)
  try {
    assert.equal(await Promise.race([entered.promise, sending]), step)
    await run()
  } finally {
    release.resolve()
    await sending
  }
  return sending
}
