import assert from "node:assert/strict"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { botSetup } from "./bot-home-fixture.mjs"
import { projectBots } from "./bot-roster.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { botDirectory } from "./bots.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { localSession } from "./mac/session.mjs"
import { serveReader } from "./reader.mjs"
import { voiceMutation } from "./voice-calls.mjs"
import { voiceChannel } from "./voice-channel.mjs"

const artwork = {
  aliases: { fileNames: {}, fileExtensions: {} },
  icons: {},
  harnesses: [],
  artwork: []
}
const managed = { skip: process.platform !== "darwin" }
const id = "2a99a541-9c17-4316-9e2e-26121e7f404d"
const route = "@call"
const voice = { id: "voice", title: "Voice", description: "Talk to your bot", enabled: true }
const offer = "v=0\r\ns=offer\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
const answer = offer.replace("offer", "answer")
const calls = "voice/calls"
const post = "POST /v1/" + calls
const end = "DELETE /v1/" + calls + "/" + id
const start = { action: "start", bot: "fern", sdp: offer }
const line = (body) => "@call:" + JSON.stringify(body)

async function roundTrip(client, input) {
  const data = []
  const output = new PassThrough()
  output.on("data", (chunk) => data.push(chunk))
  const incoming = Readable.from([line(input) + "\n"])
  await serveReader("{}", client.open, client.callbacks, incoming, output)
  const [launch, response, trailing] = Buffer.concat(data).toString().split("\n")
  assert.equal(launch, "{}")
  assert.equal(trailing, "")
  return JSON.parse(response)
}

async function home(t, mode) {
  const setup = botSetup()
  const { routes, session } = setup
  const server = await managedServer(t, { routes })
  setup.register(server.pages)
  await registerSession(setup, server.pages, server.root)
  const flag = { ...voice }
  const requests = []
  server.pages.set("/v1/feature-flags", { flags: [flag] })
  server.pages.set("/v1/voice/settings", { hasApiKey: true })
  routes[post] = (body) => {
    requests.push(body)
    return {
      status: 201,
      body: { id, sessionId: session.id, sdp: answer, secret: "unrelated" }
    }
  }
  routes[end] = (body) => {
    assert.equal(body, undefined)
    return { status: 204 }
  }
  const client = await localSession(server.home, mode, artwork)
  t.after(() => client.callbacks.close())
  await client.open("@bots")
  const page = await client.open("bot:fern")
  assert.ok(page.bot_scope)
  const writes = () => server.requests.filter((request) => !request.startsWith("GET "))
  return {
    client,
    flag,
    requests,
    writes,
    navigation: JSON.parse(client.input).navigation,
    input: { ...start, scope: page.bot_scope },
    send: (input) => roundTrip(client, input)
  }
}

async function complete(send, pending, action = "poll") {
  const deadline = AbortSignal.timeout(10000)
  assert.ok(pending.waiting)
  let current = pending
  while (current.waiting) {
    await setImmediate(undefined, { signal: deadline })
    current = await send({ action, ticket: pending.ticket })
    assert.equal(current.ticket, pending.ticket)
  }
  return current
}

test(
  "an installed interactive bot call uses its verified session through the private reader",
  managed,
  async (t) => {
    const { requests, writes, navigation, input, send } = await home(t, "interactive")
    assert.equal(navigation.bot_calls, true)
    assert.equal(navigation.voice_enabled, true)
    const pending = await send({ ...input, sessionId: "wrong-session" })
    assert.deepEqual(pending, { route, ok: true, waiting: true, ticket: pending.ticket })
    assert.equal((await send(input)).reason, "busy")
    assert.equal((await send({ action: "poll", ticket: "stale" })).ok, false)
    const active = await complete(send, pending)
    assert.ok(active.key)
    assert.notEqual(active.key, id)
    assert.deepEqual(active, {
      route,
      ok: true,
      ticket: pending.ticket,
      key: active.key,
      call_answer: answer
    })
    assert.deepEqual(requests, [{ sessionId: "fern-session", sdp: offer }])
    assert.deepEqual(writes(), [post])
    assert.equal((await send({ action: "poll", ticket: pending.ticket })).ok, false)
    for (const [key, expected] of [
      [id, false],
      [active.key, true],
      [active.key, false]
    ]) {
      const result = await complete(send, await send({ action: "hangup", key }))
      assert.equal(result.ok, expected)
    }
    assert.deepEqual(writes(), [post, end])
  }
)

test(
  "a read-only bot session never offers signaling or dispatches either request",
  managed,
  async (t) => {
    const { client, navigation, send, input, writes } = await home(t, "read-only")
    assert.equal(client.callbacks.call, undefined)
    assert.equal(navigation.bot_calls, undefined)
    assert.deepEqual(await send(input), { route, ok: false })
    assert.deepEqual(await send({ action: "hangup", key: id }), { route, ok: false })
    assert.deepEqual(writes(), [])
  }
)

test(
  "the installed reader rechecks the voice flag and selected bot at call time",
  managed,
  async (t) => {
    const { flag, send, input, writes } = await home(t, "interactive")
    flag.enabled = false
    assert.equal((await complete(send, await send(input))).reason, "disabled")
    flag.enabled = true
    assert.equal((await complete(send, await send({ ...input, scope: "stale" }))).reason, "bot")
    assert.deepEqual(writes(), [])
  }
)

test(
  "closing the managed client owns one hangup even when the call page is gone",
  managed,
  async (t) => {
    const { client, writes, input, send } = await home(t, "interactive")
    assert.equal((await complete(send, await send(input))).ok, true)
    await client.open("@bots")
    await client.callbacks.close()
    assert.deepEqual(writes(), [post, end])
  }
)

test("the writer only recognizes complete call targets with exact payloads", () => {
  const body = { sessionId: "s", sdp: offer }
  assert.equal(voiceMutation("POST", calls, body).status, 201)
  assert.deepEqual(voiceMutation("DELETE", calls + "/" + id), { status: 204, payload: {} })
  for (const [method, path, payload] of [
    ["POST", calls, { ...body, extra: true }],
    ["POST", calls, { ...body, sdp: "missing" }],
    ["POST", calls, { ...body, sessionId: "s/t" }],
    ["PATCH", calls, body],
    ["DELETE", calls],
    ["DELETE", calls + "/" + id + "/extra"],
    ["DELETE", calls + "/" + id + "?all=true"],
    ["DELETE", calls + "/" + id, {}]
  ])
    assert.throws(() => voiceMutation(method, path, payload))
})

const get = (path) => (path === "feature-flags" ? { flags: [voice] } : { hasApiKey: true })

function stalled() {
  const { bot, register } = botSetup()
  const navigation = { projects: [], workspaces: [], sessions: [] }
  register(new Map([["/v1/navigation", navigation]]))
  const info = { kind: "local", id: "local", machineId: "mac" }
  const expected = projectBots(info, navigation, [bot]).routes.get(bot.id)
  const selected = { expected }
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers())
  const reached = Array.from({ length: 3 }, () => Promise.withResolvers())
  const writes = []
  let index = 0
  async function waitForGate() {
    reached[index].resolve()
    await gates[index++].promise
  }
  const bots = {
    idleHome: () => selected,
    async editTarget() {
      await waitForGate()
      return { expected, bot }
    }
  }
  const channel = voiceChannel(bots, get, async (method, path) => {
    writes.push(method + " /v1/" + path)
    if (method === "POST") {
      await waitForGate()
      return { id, sessionId: bot.sessionId, sdp: answer }
    }
    return undefined
  })
  const send = (body) => channel.request(line(body))
  return { channel, writes, gates, reached, send }
}

for (const phase of [0, 1, 2]) {
  const step = ["before posting", "during setup", "while confirming ownership"][phase]
  test("cancellation " + step + " never delivers the answer or leaves a line open", async () => {
    const { channel, send, writes, gates, reached } = stalled()
    const pending = send({ ...start, scope: "editor" })
    for (let i = 0; i < phase; i++) gates[i].resolve()
    await reached[phase].promise
    assert.equal(send({ action: "cancel", ticket: "other" }).ok, false)
    assert.deepEqual(send({ action: "cancel", ticket: pending.ticket }), pending)
    for (const gate of gates) gate.resolve()
    const result = await complete(send, pending)
    assert.equal(result.call_answer, undefined)
    assert.equal(result.key, undefined)
    await channel.close()
    assert.deepEqual(writes, phase === 0 ? [] : [post, end])
  })
}

test("a cancellation queued behind a ready answer still owns its hangup", async () => {
  const { channel, send, writes, gates } = stalled()
  const pending = send({ ...start, scope: "editor" })
  for (const gate of gates) gate.resolve()
  await setImmediate()
  const result = await complete(send, pending, "cancel")
  assert.equal(result.call_answer, undefined)
  assert.equal(result.key, undefined)
  assert.deepEqual(writes, [post, end])
  await channel.close()
  assert.deepEqual(writes, [post, end])
})

test("malformed and abandoned calls cannot acquire a reader task", async () => {
  const { channel, send, writes } = stalled()
  for (const input of [
    "",
    "@call:",
    "@call:null",
    "@call:{",
    line(start),
    line({ action: "hangup" })
  ])
    assert.equal(channel.request(input).ok, false)
  await channel.close()
  assert.equal(send({ ...start, scope: "editor" }).ok, false)
  assert.deepEqual(writes, [])
})

test("a polling bot home can finish refreshing while voice setup is in flight", async () => {
  const { bot, register, conversation, context } = botSetup()
  const pages = new Map([["/v1/navigation", { projects: [], workspaces: [], sessions: [] }]])
  register(pages)
  const info = { kind: "local", id: "local", machineId: "mac" }
  const loading = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let held = false
  const load = async (path) => {
    if (path.endsWith("/transcript?limit=32")) return context
    if (path.endsWith("/conversation?limit=32") && held) {
      loading.resolve()
      await finish.promise
    }
    return pages.get("/v1/" + path.split("?")[0])
  }
  const bots = botDirectory(info, load, { offerBot: () => ({}) })
  await bots.load()
  const initial = await bots.open("bot:fern")
  const writes = []
  const refreshing = Promise.withResolvers()
  const channel = voiceChannel(bots, get, async (method) => {
    writes.push(method)
    if (method === "POST") {
      held = true
      conversation.working = true
      refreshing.resolve(bots.open("bot:fern"))
      await loading.promise
      return { id, sessionId: bot.sessionId, sdp: answer }
    }
    return undefined
  })
  const send = (body) => channel.request(line(body))
  const pending = send({ ...start, scope: initial.bot_scope })
  assert.equal(pending.ok, true)
  await loading.promise
  await setImmediate()
  assert.equal(send({ action: "poll", ticket: pending.ticket }).waiting, true)
  finish.resolve()
  assert.equal((await refreshing.promise).bot_archive, initial.bot_archive)
  const live = await complete(send, pending)
  assert.equal(live.call_answer, answer)
  assert.deepEqual(writes, ["POST"])
  await channel.close()
  assert.deepEqual(writes, ["POST", "DELETE"])
})
