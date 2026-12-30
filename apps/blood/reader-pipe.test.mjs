import assert from "node:assert/strict"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { PassThrough, Readable, Writable } from "node:stream"
import { test } from "node:test"

import { serveReader } from "./reader.mjs"

const launch = '{"navigation":{}}'
const startup = Buffer.from(launch + "\n")
const lineLimit = 1024 * 1024
const openRoute = async (route) => ({ route, ok: true })
const thumbnailKey = "a9bee030-04fc-47cc-ad06-7869435791de"
const batch = "first\n@archive:{}\n"

function pipe(t, incoming = new PassThrough(), outgoing = new PassThrough()) {
  t.after(() => {
    incoming.destroy()
    outgoing.destroy()
  })
  return { incoming, outgoing }
}

async function exchange(t, chunks, callbacks = {}, open = assert.fail) {
  const { incoming, outgoing } = pipe(t, Readable.from(chunks))
  const received = []
  outgoing.on("data", (chunk) => received.push(chunk))
  await serveReader(launch, open, callbacks, incoming, outgoing)
  return Buffer.concat(received)
}

function jsonReplies(bytes) {
  const lines = bytes.toString().split("\n")
  assert.equal(lines.shift(), launch)
  assert.equal(lines.pop(), "")
  return lines.map((line) => JSON.parse(line))
}

test("the reader answers a question once without putting response data in the receipt", async (t) => {
  const input = {
    ticket: "answer-token",
    outcome: "answered",
    answers: [{ question: 0, options: [1] }]
  }
  const line = "@answer:" + JSON.stringify(input) + "\n"
  const calls = []
  const callbacks = {
    async answer(value) {
      calls.push(value)
      return { route: "@answer", ok: true, private: "omitted" }
    }
  }
  const ok = { route: "@answer", ok: true }
  const failed = { route: "@answer", ok: false, reason: "rejected" }
  const oversized = "@answer:" + JSON.stringify({ ...input, ticket: "é".repeat(16_384) }) + "\n"
  const bytes = await exchange(
    t,
    ["@answer:{\n", oversized, line.slice(0, 7), line.slice(7)],
    callbacks
  )
  assert.deepEqual(jsonReplies(bytes), [failed, failed, ok])
  assert.deepEqual(calls, [input])
  assert.deepEqual(jsonReplies(await exchange(t, [line])), [failed])
  const interrupted = await exchange(t, [line], { answer: interruptedAnswer })
  assert.deepEqual(jsonReplies(interrupted), [{ ...failed, reason: "uncertain" }])
})

async function interruptedAnswer() {
  throw new Error("ignored user input")
}

function gatedOutput(blockedWrite) {
  const writing = Promise.withResolvers()
  const writes = []
  const destination = new Writable({
    highWaterMark: 1,
    write(bytes, _encoding, done) {
      writes.push(bytes)
      if (writes.length === blockedWrite) writing.resolve(done)
      else done()
    }
  })
  return { destination, writing: writing.promise, writes }
}

async function gatedRequest(t) {
  const { incoming, outgoing } = pipe(t)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const calls = []
  const received = []
  outgoing.on("data", (chunk) => received.push(chunk))

  function open(route) {
    calls.push(route)
    entered.resolve()
    return release.promise
  }

  function archive(line) {
    calls.push(line)
    return { route: "@archive", ok: true }
  }

  const reading = serveReader(launch, open, { archive }, incoming, outgoing)
  incoming.write(batch)
  await entered.promise
  return { incoming, outgoing, release, reading, calls, received }
}

function assertDetached(incoming, outgoing) {
  assert.equal(incoming.listenerCount("data"), 0)
  for (const stream of [incoming, outgoing]) {
    for (const name of ["error", "close", "end", "finish"]) {
      assert.equal(stream.listenerCount(name), 0, name)
    }
  }
}

test("the reader sends the launch packet first and answers before EOF", async (t) => {
  const { incoming, outgoing } = pipe(t)
  const lines = createInterface({ input: outgoing })
  t.after(() => lines.close())
  const launched = once(lines, "line")
  const reading = serveReader(launch, openRoute, { close: assert.fail }, incoming, outgoing)
  assert.deepEqual(await launched, [launch])

  const reply = once(lines, "line")
  incoming.write("@sidebar\n")
  const [line] = await reply
  assert.deepEqual(JSON.parse(line), { route: "@sidebar", ok: true })

  incoming.end()
  await reading
  assert.equal(outgoing.writable, true)
})

test("the reader accepts an exact model refresh followed by normal catalog polling", async (t) => {
  const requests = "@models-refresh\n@models\n@models-refresh:extra\n@models\n"
  const replies = await exchange(t, [requests], {}, openRoute)
  assert.deepEqual(jsonReplies(replies), [
    { route: "@models-refresh", ok: true },
    { route: "@models", ok: true }
  ])
})

test("split UTF-8 and CRLF preserve a send and its place before a batched launch", async (t) => {
  const request = { session: "chat", ticket: "one", retry: false, text: "hello 🌿" }
  const send = Buffer.from("@send:" + JSON.stringify(request) + "\r")
  const split = send.indexOf("🌿") + 1
  const chunks = [
    send.subarray(0, split),
    send.subarray(split),
    '\n@launch:{"ticket":"two","retry":false}\n'
  ]
  const calls = []
  const bytes = await exchange(t, chunks, {
    async submit(value) {
      calls.push(value)
      return "accepted"
    },
    async start(value) {
      calls.push(value)
      return { route: "@launch", ok: true, ticket: value.ticket }
    }
  })

  assert.deepEqual(calls, [request, { ticket: "two", retry: false }])
  assert.deepEqual(jsonReplies(bytes), [
    { route: "@send", ok: true, ticket: "one", delivery: "accepted" },
    { route: "@launch", ok: true, ticket: "two" }
  ])
})

test("binary thumbnail bytes, a missing picture and the next JSON reply stay framed", async (t) => {
  const calls = []
  const requests = "@picture:thumbnail:" + thumbnailKey + "\n@picture:bad\n@pin:{}\n"
  const bytes = await exchange(t, [requests], {
    async thumbnail(key) {
      calls.push(key)
      return { width: 1, height: 1, pixels: Buffer.from([10, 13, 255, 0]) }
    },
    async pin(route) {
      calls.push(route)
      return { route: "@pin", ok: true }
    }
  })

  assert.deepEqual(calls, [thumbnailKey, "@pin:{}"])
  const expected = Buffer.concat([
    startup,
    Buffer.from([0, 1, 0, 1, 10, 13, 255, 0, 0]),
    Buffer.alloc(4),
    Buffer.from('{"route":"@pin","ok":true}\n')
  ])
  assert.deepEqual(bytes, expected)
})

test("offline mode accepts preferences and stops at the first other request", async (t) => {
  const changes = []
  const bytes = await exchange(t, ["@preferences:{}\n@sidebar\n@preferences:later\n"], {
    offline: true,
    preferences(line) {
      changes.push(line)
      return { route: "@preferences", ok: true }
    }
  })
  assert.deepEqual(changes, ["@preferences:{}"])
  assert.deepEqual(jsonReplies(bytes), [{ route: "@preferences", ok: true }])
})

test("open failures and oversized JSON replies keep their route-specific fallbacks", async (t) => {
  const large = "é".repeat(lineLimit / 2)
  const open = async (route) => {
    if (route === "missing") throw new Error("unavailable")
    return { route, ok: true, text: large }
  }
  const callbacks = {
    botForm: async () => ({ route: "@bot-form", ok: true, text: large }),
    pin: async () => ({ route: "@pin", ok: true, text: large }),
    start: async () => ({ route: "@launch", ok: true, text: large })
  }
  const requests = [
    "missing\nlarge\n@bot-form:{}\n@pin:{}\n",
    '@launch:{"ticket":"two","retry":false}\n@add-project:{}\n'
  ]
  const bytes = await exchange(t, requests, callbacks, open)
  assert.deepEqual(jsonReplies(bytes), [
    { route: "missing", ok: false, lines: [] },
    { route: "large", ok: false },
    { route: "@bot-form", ok: false, reason: "unconfirmed" },
    { route: "@pin", ok: false },
    { route: "@launch", ok: false },
    { route: "@add-project", ok: false, reason: "unconfirmed" }
  ])
})

test("EOF discards even a valid send without a complete delimiter", async (t) => {
  const send = '@send:{"session":"chat","ticket":"one","retry":false}'
  const submissions = []
  const submit = (value) => submissions.push(value)
  for (const suffix of ["", "\r"]) {
    const bytes = await exchange(t, ["@pin:{}\n" + send + suffix], { submit })
    assert.deepEqual(jsonReplies(bytes), [{ route: "@pin", ok: false }])
  }
  assert.deepEqual(submissions, [])
})

test("a full-size line fits, but an oversized line cannot dispatch or leak a suffix", async (t) => {
  const full = "@save-source:{}".padEnd(lineLimit)
  const oversized = "@rename:" + "é".repeat(lineLimit / 2)
  const chunks = [full, "\r", "\n" + oversized + "\n@rename:later\n"]
  const bytes = await exchange(t, chunks, { rename: assert.fail })
  assert.deepEqual(jsonReplies(bytes), [{ route: "@save-source", ok: false }])
})

test("an oversized partial request closes the reply pipe without waiting for EOF", async (t) => {
  const { incoming, outgoing } = pipe(t)
  const reading = serveReader(launch, assert.fail, { rename: assert.fail }, incoming, outgoing)
  incoming.write("@rename:")
  incoming.write(Buffer.alloc(lineLimit, 97))
  await reading
  assert.equal(outgoing.writableEnded, true)
  assert.deepEqual(outgoing.read(), startup)
})

test("invalid routes, embedded CR and broken UTF-8 stop before a mutation", async (t) => {
  const invalid = [["@unknown:{}"], ["@archive:{}\rjunk"], ["@archive:", Buffer.from([255])]]
  for (const chunks of invalid) {
    const bytes = await exchange(t, [...chunks, "\n@archive:{}\n"], { archive: assert.fail })
    assert.deepEqual(bytes, startup)
  }
})

test("a broken pipe during startup stops a reader with no incoming data", async (t) => {
  const broken = Object.assign(new Error("disconnected"), { code: "EPIPE" })
  const destination = new Writable({
    write(_bytes, _encoding, done) {
      done(broken)
    }
  })
  const { incoming, outgoing } = pipe(t, new PassThrough(), destination)
  await serveReader(launch, assert.fail, {}, incoming, outgoing)
  assert.equal(outgoing.errored, broken)
  assert.equal(incoming.listenerCount("data"), 0)
})

test("a failed write under backpressure stops the next request", async (t) => {
  const { destination, writing } = gatedOutput(2)
  const requests = Readable.from([batch])
  const { incoming, outgoing } = pipe(t, requests, destination)
  const reading = serveReader(launch, openRoute, { archive: assert.fail }, incoming, outgoing)

  const finish = await writing
  const broken = Object.assign(new Error("peer closed"), { code: "EPIPE" })
  finish(broken)
  await reading
  assert.equal(outgoing.errored, broken)
  assertDetached(incoming, outgoing)
})

test("an input reset interrupts a blocked startup or reply write", async (t) => {
  for (const blockedWrite of [1, 2]) {
    const { destination, writing, writes } = gatedOutput(blockedWrite)
    const { incoming, outgoing } = pipe(t, new PassThrough(), destination)
    const calls = []
    const open = (route) => {
      calls.push(route)
      return { route, ok: true }
    }
    const reading = serveReader(launch, open, { archive: assert.fail }, incoming, outgoing)
    incoming.write(batch)
    const finish = await writing
    incoming.destroy(Object.assign(new Error("reset"), { code: "ECONNRESET" }))
    await reading
    assertDetached(incoming, outgoing)

    finish(Object.assign(new Error("late failure"), { code: "EPIPE" }))
    assert.equal(writes.length, blockedWrite)
    assert.deepEqual(calls, blockedWrite === 1 ? [] : ["first"])
  }
})

test("a destroyed input stops a multipart reply even without a close event", async (t) => {
  const incoming = new PassThrough({ emitClose: false })
  const writes = []
  const outgoing = new Writable({
    write(bytes, _encoding, done) {
      writes.push(bytes)
      if (writes.length === 2) incoming.destroy()
      done()
    }
  })
  pipe(t, incoming, outgoing)
  const callbacks = {
    thumbnail: () => ({ width: 1, height: 1, pixels: Buffer.alloc(4) }),
    archive: assert.fail
  }
  const reading = serveReader(launch, assert.fail, callbacks, incoming, outgoing)
  incoming.write("@picture:thumbnail:" + thumbnailKey + "\n@archive:{}\n")
  await reading
  assert.deepEqual(writes, [startup, Buffer.from([0, 1, 0, 1])])
  assertDetached(incoming, outgoing)
})

test("either pipe closing interrupts the callback and discards the buffered archive", async (t) => {
  for (const side of ["incoming", "outgoing"]) {
    const session = await gatedRequest(t)
    const { incoming, outgoing, release, reading, calls, received } = session
    const closed = once(session[side], "close")
    session[side].destroy()
    await closed
    await reading
    assertDetached(incoming, outgoing)
    if (side === "incoming") assert.equal(outgoing.writable, true)

    release.resolve({ route: "first", ok: true })
    await release.promise
    assert.deepEqual(calls, ["first"])
    assert.deepEqual(Buffer.concat(received), startup)
  }
})

test("clean EOF drains buffered requests in order and discards the partial tail", async (t) => {
  const { incoming, outgoing, release, reading, calls, received } = await gatedRequest(t)
  const closed = once(incoming, "close")
  incoming.end("@pin:{}\npartial")
  await closed
  assert.equal(incoming.readableEnded, true)
  assert.deepEqual(calls, ["first"])

  release.resolve({ route: "first", ok: true })
  await reading
  assert.deepEqual(calls, ["first", "@archive:{}"])
  assert.deepEqual(jsonReplies(Buffer.concat(received)), [
    { route: "first", ok: true },
    { route: "@archive", ok: true },
    { route: "@pin", ok: false }
  ])
  assert.equal(outgoing.writable, true)
  assertDetached(incoming, outgoing)
})

test("output loss stops a pending change and observes its late rejection", async (t) => {
  const { incoming, outgoing } = pipe(t)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const star = () => {
    entered.resolve()
    return release.promise
  }
  const callbacks = { star, archive: assert.fail }
  const reading = serveReader(launch, assert.fail, callbacks, incoming, outgoing)
  incoming.write("@project-star:{}\n@archive:{}\n")
  await entered.promise
  outgoing.destroy()
  await reading
  assertDetached(incoming, outgoing)
  release.reject(new Error("late change failure"))
})

test("an unexpected input error rejects a blocked request with the original error", async (t) => {
  const { incoming, outgoing, release, reading, calls, received } = await gatedRequest(t)
  const failure = Object.assign(new Error("read failed"), { code: "EIO" })
  incoming.destroy(failure)
  await assert.rejects(reading, (error) => error === failure)
  assertDetached(incoming, outgoing)
  release.resolve({ route: "first", ok: true })
  assert.deepEqual(calls, ["first"])
  assert.deepEqual(Buffer.concat(received), startup)
})

test("a reset ends the session while other input errors propagate", async (t) => {
  for (const code of ["ECONNRESET", "EIO"]) {
    const { incoming, outgoing } = pipe(t)
    const failure = Object.assign(new Error(code), { code })
    const reading = serveReader(launch, assert.fail, {}, incoming, outgoing)
    incoming.destroy(failure)
    if (code === "ECONNRESET") await reading
    else await assert.rejects(reading, (error) => error === failure)
    assert.equal(outgoing.listenerCount("error"), 0)
  }
})

test("a callback failure reaches the caller and leaves its stream listeners intact", async (t) => {
  const { incoming, outgoing } = pipe(t)
  const failure = new Error("change failed")
  const star = async () => {
    throw failure
  }
  outgoing.on("error", assert.fail)
  const reading = serveReader(launch, assert.fail, { star }, incoming, outgoing)
  incoming.write("@project-star:{}\n")
  await assert.rejects(reading, (error) => error === failure)
  assert.deepEqual(outgoing.listeners("error"), [assert.fail])
  assert.equal(incoming.listenerCount("data"), 0)
})

test("queue requests forward only the chosen action and its verified fields", async (t) => {
  const base = { session: "session-id", ticket: "queue-action", item: "chosen" }
  const open = { ...base, action: "open" }
  const send = { ...base, action: "now" }
  const text = "🌱".repeat(6000)
  const edit = { ...base, action: "edit", text: '"'.repeat(24_000) }
  const calls = []
  const input = (value) => "@queue:" + JSON.stringify({ ...base, ...value }) + "\n"
  const failure = { route: "@queue", ok: false }
  const receipt = { ...failure, ok: true, ticket: base.ticket }
  const card = { id: "kept-ef35b230-0361-44c8-8eb7-fccff103ff09-0", name: "sample.png" }
  const callbacks = {
    queue(request) {
      calls.push(request)
      return {
        ...receipt,
        private: "omitted",
        queue_version: "edited-id",
        queue_owned: true,
        queue_text: text,
        queue_files: [{ ...card, fileId: "private" }],
        delivered: "steered"
      }
    }
  }
  const encoded = input(open)
  const bytes = await exchange(
    t,
    [
      "@queue:{\n",
      input({ ...open, item: "é".repeat(32768) }),
      encoded.slice(0, 5),
      encoded.slice(5),
      input(send),
      input(edit)
    ],
    callbacks
  )
  assert.deepEqual(jsonReplies(bytes), [
    failure,
    failure,
    { ...receipt, queue_text: text, queue_files: [card], queue_owned: true },
    { ...receipt, delivered: "steered" },
    { ...receipt, queue_version: "edited-id", queue_owned: true }
  ])
  assert.deepEqual(calls, [open, send, edit])
  assert.deepEqual(jsonReplies(await exchange(t, [input(edit)], { queue: () => receipt })), [
    failure
  ])
  assert.deepEqual(jsonReplies(await exchange(t, [encoded])), [failure])
  const oversized = { queue: () => ({ ...receipt, queue_text: text + "!" }) }
  assert.deepEqual(jsonReplies(await exchange(t, [encoded], oversized)), [failure])
  const wrong = { queue: () => ({ ...receipt, ticket: "other", queue_text: "Not my text." }) }
  assert.deepEqual(jsonReplies(await exchange(t, [encoded], wrong)), [failure])
})
