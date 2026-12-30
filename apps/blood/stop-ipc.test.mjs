import assert from "node:assert/strict"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { managedConnection } from "./local-connection.mjs"
import { fetch as loopbackFetch } from "./mac/loopback.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { serveReader } from "./reader.mjs"
import { worktreeWriter } from "./worktree-http.mjs"

const launch = '{"navigation":{}}'
const request = { session: sessionId, ticket: "stop-ticket_1" }
const failed = { route: "@stop", ok: false }
const receipt = { route: "@stop", ok: true, ticket: request.ticket }
const line = (value) => "@stop:" + JSON.stringify(value)

test("the reader rejects malformed Stop lines and accepts a split 1024-byte line", async (t) => {
  const full = line(request).padEnd(1024)
  const invalid = [
    "@stop:{",
    "@stop:null",
    line({ session: sessionId }),
    line({ ticket: request.ticket }),
    line({ ...request, session: "bot:chat" }),
    line({ ...request, ticket: 42 }),
    line({ ...request, ticket: "x".repeat(129) }),
    line({ ...request, text: "private draft" }),
    full + " "
  ]
  const calls = []
  async function stop(value) {
    calls.push(value)
    return { ...receipt, session: sessionId, reason: "changed", lines: ["private reply"] }
  }

  const chunks = [invalid.join("\n") + "\n", full.slice(0, 4), full.slice(4) + "\r", "\n"]
  const replies = await exchange(t, chunks, { stop })
  assert.deepEqual(calls, [request])
  assert.deepEqual(replies, [...invalid.map(() => failed), receipt])
})

test("Stop without a callback or with a rejected callback returns only a failure", async (t) => {
  const chunks = [line(request) + "\n"]
  assert.deepEqual(await exchange(t, chunks), [failed])

  const stop = t.mock.fn(async () => {
    throw new Error("private error")
  })
  assert.deepEqual(await exchange(t, chunks, { stop }), [failed])
  assert.equal(stop.mock.callCount(), 1)
})

test("Stop strips callback data and rejects mismatched receipts", async (t) => {
  const changed = { ...failed, reason: "changed" }
  const unconfirmed = { ...failed, reason: "unconfirmed" }
  const privateData = { ...request, lines: ["private reply"], error: "private error" }
  const invalid = [
    { ...receipt, ticket: "other" },
    { route: "@stop", ok: true },
    { ...receipt, route: "@queue" },
    { ...receipt, ok: "true" },
    { ...changed, route: "@queue" },
    { ...changed, ok: 0 },
    { ...failed, reason: "busy", ...privateData },
    null
  ]
  const responses = [{ ...changed, ...privateData }, { ...unconfirmed, ...privateData }, ...invalid]
  const chunks = responses.map(() => line(request) + "\n")
  const stop = t.mock.fn(async () => responses.shift())
  const replies = await exchange(t, chunks, { stop })

  assert.equal(stop.mock.callCount(), chunks.length)
  assert.deepEqual(replies, [changed, unconfirmed, ...invalid.map(() => failed)])
})

async function exchange(t, chunks, callbacks = {}) {
  const incoming = Readable.from(chunks)
  const outgoing = new PassThrough()
  t.after(() => {
    incoming.destroy()
    outgoing.destroy()
  })
  const received = []
  outgoing.on("data", (chunk) => received.push(chunk))
  await serveReader(launch, assert.fail, callbacks, incoming, outgoing)

  const lines = Buffer.concat(received).toString().split("\n")
  assert.equal(lines.shift(), launch)
  assert.equal(lines.pop(), "")
  return lines.map((value) => JSON.parse(value))
}

const posixOnly = { skip: process.platform === "win32" }
const session = "sessions/" + sessionId
const queuePath = "/v1/" + session + "/queue"
const cancel = session + "/cancel"
const route = "POST /v1/" + cancel
const body = { clientActionId: "6842bf60-e8c5-4c73-bd7e-cfec16770d44" }
const accepted = { status: 202, body: { cancelled: true } }

test("cancel posts the original action ID in the final check's turn", posixOnly, async (t) => {
  const { write, server, dispatches } = await connect(t)
  const writesPerCheck = []
  function validate(page, fresh) {
    assert.equal(page.session.id, sessionId)
    assert.equal(page.eventCursor, server.detail.eventCursor)
    assert.deepEqual(page.promptQueue, server.detail.promptQueue)
    assert.deepEqual(fresh, { navigation: server.navigation, queue: server.queue })
    const before = dispatches.length
    queueMicrotask(() => writesPerCheck.push(dispatches.length - before))
  }

  const draft = { ...body }
  const pending = write("POST", cancel, draft, validate)
  draft.clientActionId = "changed"
  draft.ticket = request.ticket

  assert.deepEqual(await pending, { cancelled: true })
  assert.deepEqual(writesPerCheck, [1])
  assert.deepEqual(server.writes(), [route])
  assert.equal(dispatches[0].headers["Content-Type"], "application/json")
  assert.deepEqual(JSON.parse(dispatches[0].body), body)
})

test("cancel requires a live writer and a validator before any request", posixOnly, async (t) => {
  const { write, writer, server } = await connect(t)
  await assert.rejects(write("POST", cancel, body), /check required/)
  await assert.rejects(write("POST", cancel, body, true), /check required/)
  for (const live of [false, "read-only"]) {
    await assert.rejects(writer(live)("POST", cancel, body, assert.fail), /Read-only worktree/)
  }
  assert.deepEqual(server.requests, [])
})

test("malformed cancel writes cannot fall through to a generic request", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  const validate = t.mock.fn()
  for (const [method, path, payload] of [
    ["DELETE", cancel, body],
    ["post", cancel, body],
    ["POST", cancel, undefined],
    ["POST", cancel, {}],
    ["POST", cancel, { clientActionId: request.ticket }],
    ["POST", cancel, { clientActionId: [body.clientActionId] }],
    ["POST", cancel, { clientActionId: "6842bf60-e8c5-1c73-bd7e-cfec16770d44" }],
    ["POST", cancel, { clientActionId: "6842bf60-e8c5-4c73-0d7e-cfec16770d44" }],
    ["POST", cancel, { ...body, ticket: request.ticket }],
    ["POST", "sessions//cancel", body],
    ["POST", "sessions/" + "x".repeat(129) + "/cancel", body],
    ["POST", "sessions/a%2Fb/cancel", body],
    ["POST", session + "//cancel", body],
    ["POST", session + "/./cancel", body],
    ["POST", session + "/other/../cancel", body],
    ["POST", session + "\\cancel", body],
    ["POST", cancel + "/", body],
    ["POST", cancel + "/extra", body],
    ["POST", cancel + "?force=1", body],
    ["POST", cancel + "#other", body]
  ]) {
    const label = JSON.stringify([method, path, payload])
    const checked = write(method, path, payload, validate)
    await assert.rejects(checked, /Invalid (?:stop|queue) action/, label)
    await assert.rejects(write(method, path, payload), /check required/, label)
  }
  assert.equal(validate.mock.callCount(), 0)
  assert.deepEqual(server.requests, [])
})

test("a stale, false or asynchronous final check prevents cancel", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  const stale = new Error("Turn changed")
  function validate(page, fresh) {
    if (fresh.queue.length < page.promptQueue.length) throw stale
  }

  server.pages.set(queuePath, [])
  await assert.rejects(write("POST", cancel, body, validate), stale)
  server.pages.set(queuePath, server.queue)
  await assert.rejects(
    write("POST", cancel, body, () => false),
    /check failed/
  )
  await assert.rejects(
    write("POST", cancel, body, async () => true),
    /synchronous/
  )
  await assert.rejects(
    write("POST", cancel, body, () => Promise.reject(stale)),
    /synchronous/
  )
  assert.deepEqual(server.writes(), [])
})

test("an unavailable queue blocks the final check and cancel", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  server.pages.delete(queuePath)
  server.routes["GET " + queuePath] = () => ({ status: 503, body: {} })
  const validate = t.mock.fn()

  await assert.rejects(write("POST", cancel, body, validate), /Worktree request failed/)
  assert.equal(validate.mock.callCount(), 0)
  assert.ok(server.requests.includes("GET " + queuePath))
  assert.deepEqual(server.writes(), [])
})

test("cancel rejects non-202 responses without retrying", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  const statuses = [200, 201, 204, 409, 503]
  for (const status of statuses) {
    server.routes[route] = () => ({ status, body: accepted.body })
    await assert.rejects(
      write("POST", cancel, body, () => {}),
      { status }
    )
  }
  assert.deepEqual(
    server.writes(),
    statuses.map(() => route)
  )
})

test("a replaced machine blocks chat reads and cancel", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  server.pages.get("/v1/info").machineId = "replacement"
  const validate = t.mock.fn()
  await assert.rejects(write("POST", cancel, body, validate), /Local machine changed/)
  assert.equal(validate.mock.callCount(), 0)
  assert.deepEqual(
    server.requests.toSorted((a, b) => a.localeCompare(b)),
    ["GET /v1/health", "GET /v1/info"]
  )
})

test("a 202 from a replaced machine cannot confirm cancel", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  server.routes[route] = (_body, context) => {
    context.info.machineId = "replacement"
    return accepted
  }
  await assert.rejects(
    write("POST", cancel, body, () => {}),
    /Local machine changed/
  )
  assert.deepEqual(server.writes(), [route])
})

async function connect(t) {
  const server = await queuedServer(t, {
    items: [{ text: "Steer this turn", steered: true }, "Review next"],
    routes: { [route]: () => accepted }
  })
  const dispatches = []
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (options.method === "POST") dispatches.push(options)
    return loopbackFetch(url, options)
  })
  const { record, checkMachine } = await managedConnection(server.home, "interactive")
  server.requests.length = 0
  const stop = new AbortController()
  t.after(() => stop.abort())
  const writer = (live) => worktreeWriter(record, live, stop, checkMachine)
  return { write: writer(true), writer, server, dispatches }
}

const config = session + "/config"
const changes = { ...body, configId: "engine", value: "opus[1m]" }

const configLine = (payload) => "@config:" + JSON.stringify(payload)

test("only complete config picks cross the reader pipe, with minimal matching receipts", async (t) => {
  const pick = { ...request, field: changes.configId, value: changes.value }
  const failure = { route: "@config", ok: false }
  const success = { route: "@config", ok: true, ticket: pick.ticket }
  const invalid = [
    null,
    request,
    { ...pick, ticket: "" },
    { ...pick, value: " " },
    { ...pick, field: "__proto__" },
    { ...pick, value: 42 },
    { ...pick, field: "effort\n" },
    { ...pick, name: "private label" }
  ]
  const full = configLine(pick).padEnd(4096)
  const chunks = [
    invalid.map(configLine).join("\n") + "\n" + full + " \n",
    full.slice(0, 3),
    full.slice(3) + "\n"
  ]
  const apply = t.mock.fn(async () => ({ ...success, configOptions: ["private"] }))
  assert.deepEqual(await exchange(t, chunks, { config: apply }), [
    ...invalid.map(() => failure),
    failure,
    success
  ])
  assert.deepEqual(
    apply.mock.calls.map((call) => call.arguments),
    [[pick]]
  )
  const input = [configLine(pick) + "\n"]
  assert.deepEqual(await exchange(t, input), [failure])
  for (const result of [
    receipt,
    { ...success, ticket: "different" },
    { ...failure, reason: "unconfirmed" }
  ]) {
    assert.deepEqual(await exchange(t, input, { config: async () => result }), [failure])
  }
  for (const reason of ["unknown", "changed", "rejected"]) {
    const result = { ...failure, reason, detail: "private" }
    assert.deepEqual(await exchange(t, input, { config: async () => result }), [
      { ...failure, reason }
    ])
  }
})

test(
  "config actions require an interactive writer, a guarded route and a fresh check",
  posixOnly,
  async (t) => {
    const { write, writer, server } = await connect(t)
    await assert.rejects(writer(false)("POST", config, changes, assert.fail), /Read-only worktree/)
    await assert.rejects(write("POST", config, changes), /check required/)
    const check = t.mock.fn()
    for (const [method, path, payload] of [
      ["DELETE", config, changes],
      ["POST", session + "/./config", changes],
      ["POST", config + "?option=value", changes],
      ["POST", config, { ...changes, ticket: "extra" }],
      ["POST", config, { ...changes, configId: "prototype" }],
      ["POST", config, { ...changes, value: "new\nline" }],
      ["POST", config, { ...changes, clientActionId: "bad" }]
    ])
      await assert.rejects(write(method, path, payload, check))
    assert.equal(check.mock.callCount(), 0)
    assert.deepEqual(server.requests, [])
    await assert.rejects(
      write("POST", config, changes, () => {
        throw new Error("stale")
      }),
      /stale/
    )
    assert.deepEqual(server.writes(), [])
  }
)

test("config requires 202 and sends only the validated body", posixOnly, async (t) => {
  const { write, server, dispatches } = await connect(t)
  const target = "POST /v1/" + config
  const selected = { configId: changes.configId, configOptions: [] }
  server.routes[target] = () => ({ status: 200, body: selected })
  await assert.rejects(
    write("POST", config, changes, () => {}),
    { status: 200 }
  )
  server.routes[target] = () => ({ status: 202, body: selected })
  const draft = { ...changes }
  const result = write("POST", config, draft, (page, fresh) => {
    assert.equal(page.session.id, sessionId)
    assert.deepEqual(fresh.queue, server.queue)
  })
  draft.value = "changed"
  assert.deepEqual(await result, selected)
  assert.deepEqual(server.writes(), [target, target])
  assert.deepEqual(
    dispatches.map((dispatch) => JSON.parse(dispatch.body)),
    [changes, changes]
  )
})

test("response retry takes only a session and a single-use ticket across the reader", async (t) => {
  const prefix = "@retry:"
  const negative = { route: "@retry", ok: false }
  const positive = { route: "@retry", ok: true, ticket: request.ticket }
  const valid = prefix + JSON.stringify(request)
  const retry = t.mock.fn(async () => ({
    ...positive,
    text: "old text",
    clientActionId: "internal"
  }))
  const invalid = [
    prefix + "null",
    prefix + "{",
    prefix + JSON.stringify({ ...request, messageId: "other" }),
    prefix + JSON.stringify({ ...request, session: "bot:" + sessionId }),
    prefix + JSON.stringify({ ...request, text: "new text" }),
    prefix + JSON.stringify({ ...request, ticket: false }),
    valid.padEnd(1025)
  ]
  const chunks = [...invalid.map((item) => item + "\n"), valid.slice(0, 2), valid.slice(2) + "\n"]
  assert.deepEqual(await exchange(t, chunks, { retry }), [...invalid.map(() => negative), positive])
  assert.equal(retry.mock.callCount(), 1)
  assert.deepEqual(retry.mock.calls[0].arguments, [request])
  assert.deepEqual(await exchange(t, [valid + "\n"], { stop: assert.fail }), [negative])
})

test("response retry in the reader trims diagnostics and refuses a mismatched receipt", async (t) => {
  const negative = { route: "@retry", ok: false }
  const pending = { ...negative, reason: "unconfirmed" }
  const changed = { ...negative, reason: "changed" }
  const result = [
    { ...changed, prompt: "internal" },
    { ...pending, stack: "internal" },
    { ...negative, reason: "internal" },
    { ...receipt },
    { route: "@retry", ok: true, ticket: "other" }
  ]
  const chunks = result.map(() => "@retry:" + JSON.stringify(request) + "\n")
  const retry = async () => result.shift()
  assert.deepEqual(await exchange(t, chunks, { retry }), [
    changed,
    pending,
    negative,
    negative,
    negative
  ])
  assert.equal(result.length, 0)
})
