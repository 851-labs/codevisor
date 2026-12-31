import assert from "node:assert/strict"
import test from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { projectBots } from "./bot-roster.mjs"
import { voiceCalls } from "./voice-calls.mjs"

const id = "20b07ace-ff4d-4e1d-86c6-b8328e111c20"
const otherId = "b98fd963-2dee-42b1-adac-23eff331c38c"
const offer = [
  "v=0",
  "o=- 7234567890123456789 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "a=group:BUNDLE 0 1",
  "a=msid-semantic: WMS",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111 63 0 8",
  "c=IN IP4 0.0.0.0",
  "a=ice-ufrag:abcd",
  "a=ice-pwd:synthetic+data/123456789",
  "a=ice-options:trickle",
  "a=fingerprint:sha-256 " + Array(32).fill("AB").join(":"),
  "a=setup:actpass",
  "a=mid:0",
  "a=sendrecv",
  "a=rtpmap:111 opus/48000/2",
  "a=fmtp:111 minptime=10;useinbandfec=1",
  "a=candidate:1 1 udp 2122260223 test.local 50123 typ host generation 0 network-cost 999",
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
  "a=mid:1",
  "a=sctp-port:5000",
  "a=max-message-size:262144",
  "a=x-test:token=synthetic",
  ""
].join("\r\n")
const answer = offer.replace("actpass", "active").replaceAll("\r\n", "\n")
const request = { bot: "fern", scope: "editor", sdp: offer }
const failed = { ok: false, reason: "failed" }
const busy = { ok: false, reason: "busy" }
const stale = { ok: false, reason: "bot" }

function fixture() {
  const { bot, register } = botSetup()
  const navigation = { projects: [], workspaces: [], sessions: [] }
  register(new Map([["/v1/navigation", navigation]]))
  const info = { kind: "local", id: "local", machineId: "mac" }
  const expected = projectBots(info, navigation, [bot]).routes.get(bot.id)
  const flag = { id: "voice", title: "Voice", description: "Bot calls", enabled: true }
  const settings = {
    hasApiKey: true,
    voice: "marin",
    voices: [{ id: "marin", title: "Marin", detail: "Test" }]
  }
  const pages = { "feature-flags": { flags: [flag] }, "voice/settings": settings }
  const reads = []
  const posts = []
  const ends = []
  const context = {
    home: { expected },
    target: { expected: { ...expected }, bot },
    scope: request.scope,
    response: { id, sessionId: bot.sessionId, sdp: answer },
    read: (path) => pages[path],
    post: () => context.response,
    end: () => undefined
  }
  const bots = {
    idleHome: (botId) => (botId === request.bot ? context.home : undefined),
    async editTarget(botId, scope) {
      if (botId !== request.bot || scope !== context.scope) throw new Error("Stale selection")
      return context.target
    }
  }
  const calls = voiceCalls({
    bots,
    get(...args) {
      reads.push(args)
      return context.read(...args)
    },
    post(...args) {
      posts.push(args)
      return context.post(...args)
    },
    end(...args) {
      ends.push(args)
      return context.end(...args)
    }
  })
  return { calls, bot, bots, context, flag, settings, pages, reads, posts, ends }
}

test("only the bot session and offer go out, only the local key and answer come back", async () => {
  const { calls, reads, posts, ends, context, settings } = fixture()
  settings.apiKey = "synthetic-private"
  context.response.debug = "synthetic-private"
  const result = await calls.start({ ...request, sessionId: "other", key: id, apiKey: "unused" })
  assert.deepEqual(reads, [["feature-flags"], ["voice/settings"]])
  assert.deepEqual(posts, [[{ sessionId: "fern-session", sdp: offer }]])
  assert.deepEqual(result, { ok: true, key: result.key, sdp: answer })
  assert.match(result.key, /^[a-zA-Z0-9_-]{24,128}$/)
  assert.notEqual(result.key, id)
  assert.deepEqual(await calls.start(request), busy)
  for (const key of [undefined, id, request.scope, "wrong", [result.key]]) {
    assert.deepEqual(await calls.hangup({ key }), { ok: false })
  }
  assert.deepEqual(ends, [])
  context.home = undefined
  assert.deepEqual(await calls.hangup({ key: result.key }), { ok: true })
  assert.deepEqual(ends, [[id]])
})

test("a stale key cannot end a subsequent call, and shutdown ends it once", async () => {
  const { calls, context, ends } = fixture()
  const first = await calls.start(request)
  assert.deepEqual(await calls.hangup(first), { ok: true })
  context.response.id = otherId
  const second = await calls.start(request)
  assert.equal(second.ok, true)
  assert.notEqual(first.key, second.key)
  assert.deepEqual(await calls.hangup(first), { ok: false })
  assert.deepEqual(ends, [[id]])
  await Promise.all([calls.close(), calls.close()])
  assert.deepEqual(ends, [[id], [otherId]])
  assert.deepEqual(await calls.hangup(second), { ok: false })
  assert.deepEqual(await calls.start(request), failed)
})

test("disabled Voice and a missing key stop setup, malformed settings fail closed", async () => {
  const { calls, flag, settings, pages, reads, posts } = fixture()
  flag.enabled = false
  assert.deepEqual(await calls.start(request), { ok: false, reason: "disabled" })
  assert.deepEqual(reads, [["feature-flags"]])
  flag.enabled = true
  settings.hasApiKey = false
  assert.deepEqual(await calls.start(request), { ok: false, reason: "key" })
  settings.hasApiKey = "true"
  assert.deepEqual(await calls.start(request), failed)
  settings.hasApiKey = true
  pages["feature-flags"].flags.push({ ...flag, id: "VOICE" })
  assert.deepEqual(await calls.start(request), failed)
  assert.deepEqual(posts, [])
})

test("scope, home and the entire roster ownership must agree before posting", async () => {
  const { calls, context, posts } = fixture()
  assert.deepEqual(await calls.start({ ...request, scope: "expired" }), stale)
  assert.deepEqual(await calls.start({ ...request, bot: "other" }), stale)
  context.home.page = { id: "thread" }
  assert.deepEqual(await calls.start(request), stale)
  assert.deepEqual(posts, [])
  for (const change of [
    { id: "other" },
    { sessionId: "other" },
    { workspaceId: "other" },
    { projectId: "other" },
    { serverId: "other" },
    { createdAt: "later" },
    { isArchived: true },
    { archivedAt: "today" }
  ]) {
    const sample = fixture()
    Object.assign(sample.bot, change)
    assert.deepEqual(await sample.calls.start(request), stale)
    assert.deepEqual(sample.posts, [])
  }
})

test("a thread opened during the final preflight blocks the POST", async () => {
  const { calls, bots, context, posts } = fixture()
  bots.editTarget = async () => {
    context.home.page = { id: "thread" }
    return context.target
  }
  assert.deepEqual(await calls.start(request), stale)
  assert.deepEqual(posts, [])
})

test("a stale owner after POST only cleans up the originally verified session", async () => {
  for (const change of [
    (ctx) => {
      ctx.scope = "expired"
    },
    (ctx) => {
      ctx.home = { ...ctx.home }
    },
    (ctx) => {
      ctx.home.page = { id: "thread" }
    },
    (ctx) => {
      ctx.target.expected.machine = "another"
    },
    (ctx) => {
      ctx.target.bot.sessionId = "other"
    },
    (ctx) => {
      ctx.target.bot.isArchived = true
    }
  ]) {
    const { calls, context, ends } = fixture()
    context.post = () => {
      change(context)
      return context.response
    }
    assert.deepEqual(await calls.start(request), stale)
    await calls.close()
    assert.deepEqual(ends, [[id]])
  }
})

test("a foreign session or malformed server identifier never authorizes DELETE", async () => {
  for (const change of [
    { sessionId: "other" },
    { sessionId: undefined },
    { id: "../" + id },
    { id: [id] },
    { id: "call" }
  ]) {
    const { calls, context, ends, posts } = fixture()
    Object.assign(context.response, change)
    assert.deepEqual(await calls.start(request), failed)
    assert.deepEqual(await calls.start(request), busy)
    await calls.close()
    assert.equal(posts.length, 1)
    assert.deepEqual(ends, [])
  }
})

test("WebRTC descriptions preserve opaque fields up to 128 KiB measured in UTF-8", async () => {
  const { calls, context, posts, ends } = fixture()
  const prefix = offer + "a=x-test:é"
  const limit = prefix + "a".repeat(128 * 1024 - Buffer.byteLength(prefix))
  context.response.sdp = limit
  const result = await calls.start({ ...request, sdp: limit })
  assert.equal(result.ok, true)
  assert.equal(result.sdp, limit)
  assert.equal(posts[0][0].sdp, limit)
  await calls.hangup(result)

  for (const sdp of [
    null,
    [offer],
    "",
    "v=0\n",
    offer.replace("m=audio", "m=video"),
    offer.replace("opus", "op\0us"),
    offer.replace("opus", "op\rus"),
    "bad\n" + offer,
    limit + "a"
  ]) {
    assert.deepEqual(await calls.start({ ...request, sdp }), failed)
  }
  assert.equal(posts.length, 1)
  context.response.sdp = limit + "a"
  assert.deepEqual(await calls.start(request), failed)
  assert.deepEqual(ends, [[id], [id]])
})

test("shutdown before admission prevents POST even if settings arrive later", async () => {
  const { calls, posts, context, pages } = fixture()
  const pending = Promise.withResolvers()
  context.read = (path) => (path === "feature-flags" ? pending.promise : pages[path])
  const starting = calls.start(request)
  assert.deepEqual(await calls.start(request), busy)
  const closing = calls.close()
  pending.resolve(pages["feature-flags"])
  assert.deepEqual(await starting, failed)
  await closing
  assert.deepEqual(posts, [])
})

test("shutdown waits for a pending POST and cleans the late call exactly once", async () => {
  const { calls, context, ends, posts } = fixture()
  const entered = Promise.withResolvers()
  const pending = Promise.withResolvers()
  context.post = () => {
    entered.resolve()
    return pending.promise
  }
  const starting = calls.start(request)
  await entered.promise
  assert.deepEqual(await calls.start(request), busy)
  assert.deepEqual(await calls.hangup({ key: id }), { ok: false })
  const closing = Promise.all([calls.close(), calls.close()])
  pending.resolve(context.response)
  await closing
  assert.deepEqual(ends, [[id]])
  assert.deepEqual(await starting, failed)
  assert.equal(posts.length, 1)
})

test("duplicate hangups and close share a single in-flight DELETE", async () => {
  const { calls, context, ends } = fixture()
  const active = await calls.start(request)
  const pending = Promise.withResolvers()
  context.end = () => pending.promise
  const ending = calls.hangup(active)
  assert.deepEqual(await calls.hangup(active), { ok: false })
  assert.deepEqual(await calls.start(request), busy)
  const closing = calls.close()
  pending.reject(new Error(offer))
  assert.deepEqual(await ending, { ok: false })
  await closing
  await calls.close()
  assert.deepEqual(ends, [[id]])
})

test("uncertain writes stay busy without leaking transport errors or resending", async (t) => {
  const logs = ["log", "error", "warn", "debug", "info"].map((method) =>
    t.mock.method(console, method, () => undefined)
  )
  for (const stage of ["post", "end"]) {
    const { calls, context, ends, posts } = fixture()
    context[stage] = () => {
      throw new Error(offer + id)
    }
    const result = await calls.start(request)
    if (stage === "post") assert.deepEqual(result, failed)
    else assert.deepEqual(await calls.hangup(result), { ok: false })
    assert.deepEqual(await calls.start(request), busy)
    await calls.close()
    assert.equal(posts.length, 1)
    assert.deepEqual(ends, stage === "post" ? [] : [[id]])
  }
  for (const log of logs) assert.equal(log.mock.callCount(), 0)
})

test("shutdown ends a confirmed call during the final roster check", async () => {
  const { calls, context, bots, ends } = fixture()
  const entered = Promise.withResolvers()
  const pending = Promise.withResolvers()
  context.post = () => {
    bots.editTarget = () => {
      entered.resolve()
      return pending.promise
    }
    return context.response
  }
  const starting = calls.start(request)
  await entered.promise
  await calls.close()
  assert.deepEqual(ends, [[id]])
  pending.resolve(context.target)
  assert.deepEqual(await starting, failed)
  assert.deepEqual(ends, [[id]])
})

test("only an explicit same-key retry can resolve an unconfirmed hangup", async () => {
  const { calls, context, ends } = fixture()
  const active = await calls.start(request)
  context.end = async () => {
    throw new Error(answer)
  }
  assert.deepEqual(await calls.hangup(active), { ok: false })
  assert.deepEqual(await calls.hangup({ key: id }), { ok: false })
  assert.deepEqual(await calls.start(request), busy)
  assert.deepEqual(ends, [[id]])
  context.end = () => undefined
  assert.deepEqual(await calls.hangup(active), { ok: true })
  context.response.id = otherId
  assert.equal((await calls.start(request)).ok, true)
  await calls.close()
  assert.deepEqual(ends, [[id], [id], [otherId]])
})

test("failed cleanup of an invalid answer blocks another call", async () => {
  const { calls, context, ends } = fixture()
  context.response.sdp = "not SDP"
  context.end = async () => {
    throw new Error(offer)
  }
  assert.deepEqual(await calls.start(request), failed)
  assert.deepEqual(await calls.hangup({ key: id }), { ok: false })
  assert.deepEqual(await calls.hangup({}), { ok: false })
  assert.deepEqual(await calls.start(request), busy)
  await calls.close()
  assert.deepEqual(ends, [[id]])
})

test("audio-only SDP accepts IPv6, tabbed attributes and no final newline", async () => {
  const { calls, context, posts } = fixture()
  const audio = offer
    .split("m=application")[0]
    .replace("BUNDLE 0 1", "BUNDLE 0")
    .replace("IN IP4 0.0.0.0", "IN IP6 ::")
    .replace("test.local", "2001:db8::1")
    .replace("WMS", "WMS\tstream")
    .trimEnd()
  context.response.sdp = audio.replace("actpass", "passive")
  const result = await calls.start({ ...request, sdp: audio })
  assert.equal(result.ok, true)
  assert.equal(result.sdp, context.response.sdp)
  assert.deepEqual(posts, [[{ sessionId: "fern-session", sdp: audio }]])
  await calls.close()
})

test("failed preflight does not reserve the line or expose read errors", async () => {
  const { calls, context, pages, posts } = fixture()
  context.read = async () => {
    throw new Error(offer)
  }
  assert.deepEqual(await calls.start(request), failed)
  assert.deepEqual(posts, [])
  context.read = (path) => pages[path]
  assert.equal((await calls.start(request)).ok, true)
  await calls.close()
})

test("stale cleanup must finish before another bot call can start", async () => {
  const { calls, context, posts, ends } = fixture()
  const entered = Promise.withResolvers()
  const pending = Promise.withResolvers()
  context.post = () => {
    context.scope = "renewed"
    return context.response
  }
  context.end = () => {
    entered.resolve()
    return pending.promise
  }
  const starting = calls.start(request)
  await entered.promise
  const next = { ...request, scope: context.scope }
  assert.deepEqual(await calls.start(next), busy)
  assert.equal(posts.length, 1)
  pending.resolve()
  assert.deepEqual(await starting, stale)
  context.response.id = otherId
  assert.equal((await calls.start(next)).ok, true)
  await calls.close()
  assert.deepEqual(ends, [[id], [otherId]])
})

test("a refreshed home keeps its ongoing call only while its verified identity is continuous", async () => {
  for (const change of ["unchanged", "reopened", "renamed", "switched", "thread"]) {
    const { calls, context, ends } = fixture()
    const archive = { name: "Fern", key: "original" }
    context.home.archive = archive
    context.post = () => {
      context.home = { ...context.home }
      if (change === "reopened") context.home.archive = { ...archive }
      if (change === "renamed") context.target.bot.name = "Flora"
      if (change === "switched") context.home.expected = { ...context.home.expected }
      if (change === "thread") context.home.page = { id: "thread" }
      return context.response
    }
    const response = await calls.start(request)
    if (change === "unchanged") {
      assert.equal(response.ok, true)
      assert.deepEqual(ends, [])
    } else {
      assert.deepEqual(response, stale)
    }
    await calls.close()
    assert.deepEqual(ends, [[id]])
  }
})
