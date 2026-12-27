import assert from "node:assert/strict"
import { test } from "node:test"

import { readThread } from "./bot-thread.mjs"

const owner = Object.freeze({
  id: "bot-release",
  session: "chat-release",
  server: "server-a",
  machine: "installation-a"
})
const release = Object.freeze({
  kind: "bot",
  name: "Release",
  agentId: "chat-release",
  botId: "bot-release"
})
const triage = Object.freeze({
  kind: "bot",
  name: "Triage",
  agentId: "chat-triage",
  botId: "bot-triage"
})
const agent = Object.freeze({
  kind: "agent",
  name: "Fix login",
  agentId: "worker-1",
  machineId: "server-b",
  harnessId: "codex"
})
const voiceId = "5ca11ed0-0000-4000-8000-000000000001"
const threadId = "thread-1"
const listPath = "bots/bot-release/threads"
const messagePath = "threads/thread-1/messages?limit=32"
const createdAt = "2026-10-18T09:00:01.000Z"

function thread(...participants) {
  return { threadId, participants }
}

function message(sequence, from = release, fields = {}) {
  return { id: "m-" + sequence, threadId, sequence, from, text: "Ready", createdAt, ...fields }
}

function page(...messages) {
  return { messages, hasMore: false }
}

function fixture({ first = [thread(release, triage)], last = first, data = page() } = {}) {
  const calls = []
  const lists = [first, last]
  async function get(path) {
    calls.push(path)
    if (path === listPath) return lists.shift()
    if (path.startsWith(messagePath)) return data
    return assert.fail("Unexpected service")
  }
  return { get, calls }
}

test("local bots read only the selected thread and use the final roster names", async () => {
  const other = { ...thread(release, agent), threadId: "other" }
  const first = [other, thread({ ...triage, name: "Previous" }, release)]
  const last = [{ ...thread(release, triage), lastMessage: message(5) }, other]
  const text = "Yes.\n**Ready** to ship."
  const time = "2024-02-29T23:59:59.123456+02:30"
  const messages = Object.freeze([
    message(4, { ...triage, name: owner.session }, { text, createdAt: time }),
    message(3, { ...release, name: "Forged", machineId: owner.server })
  ])
  const { get, calls } = fixture({ first, last, data: { messages, hasMore: true } })

  const result = await readThread(get, owner, threadId)

  assert.deepEqual(calls, [listPath, messagePath, listPath])
  assert.deepEqual(result, {
    title: "Thread with Triage",
    peerName: "Triage",
    peerBotId: "bot-triage",
    peerAgentId: "chat-triage",
    voice: false,
    participants: [
      { kind: "bot", agentId: "chat-release", botId: "bot-release", machineId: "server-a" },
      { kind: "bot", agentId: "chat-triage", botId: "bot-triage", machineId: null }
    ],
    messages: [
      { id: "m-3", sequence: 3, text: "Ready", createdAt, author: "Release", party: "owner" },
      { id: "m-4", sequence: 4, text, createdAt: time, author: "Triage", party: "peer" }
    ],
    hasMore: true
  })
})

test("an agent can change names and harnesses across pages but keeps its machine", async () => {
  const first = [thread(agent, { ...release, machineId: owner.server })]
  const latest = fixture({ first, data: { messages: [message(3, agent)], hasMore: true } })
  const current = await readThread(latest.get, owner, threadId)
  const before = current.messages[0].sequence
  const renamed = { ...agent, name: "Login fixed", harnessId: "claude-code" }
  const older = fixture({
    first,
    last: [thread(release, renamed)],
    data: page(message(2), message(1, agent))
  })
  const previous = await readThread(older.get, owner, threadId, before)

  assert.deepEqual(older.calls, [listPath, messagePath + "&before=3", listPath])
  assert.deepEqual(previous.participants, current.participants)
  assert.equal(previous.title, "Thread with Login fixed")
  assert.equal(previous.peerName, "Login fixed")
  assert.equal(previous.peerAgentId, "worker-1")
  assert.equal(previous.peerBotId, undefined)
  assert.equal(previous.voice, false)
  assert.equal(previous.hasMore, false)
  assert.deepEqual(
    previous.messages.map(({ sequence, party, author }) => [sequence, party, author]),
    [
      [1, "peer", "Login fixed"],
      [2, "owner", "Release"]
    ]
  )

  const moved = fixture({ first: [thread(release, { ...renamed, machineId: "server-c" })] })
  const different = await readThread(moved.get, owner, threadId)
  assert.notDeepEqual(different.participants, current.participants)
})

test("only the voice agent without a bot identity gets voice presentation", async () => {
  for (const placement of [{}, { machineId: owner.server }]) {
    const voice = {
      kind: "agent",
      agentId: voiceId.toUpperCase(),
      name: "Voice assistant",
      ...placement
    }
    const first = [thread(voice, release)]
    const data = page(message(1, { ...voice, agentId: voiceId, name: "Other" }), message(2))
    const { get } = fixture({ first, data })
    const result = await readThread(get, owner, threadId)
    assert.equal(result.title, "Voice chat")
    assert.equal(result.voice, true)
    assert.equal(result.peerBotId, undefined)
    assert.equal(result.peerAgentId, voiceId.toUpperCase())
    assert.equal(result.peerName, "Voice assistant")
    assert.deepEqual(
      result.messages.map(({ author, party }) => [author, party]),
      [
        ["Voice assistant", "voice"],
        ["Release", "owner"]
      ]
    )
  }

  const bot = { ...triage, agentId: voiceId, machineId: "server-b" }
  const { get } = fixture({ first: [thread(release, bot)], data: page(message(1, bot)) })
  const result = await readThread(get, owner, threadId)
  assert.equal(result.voice, false)
  assert.equal(result.messages[0].party, "peer")
  assert.equal(result.peerBotId, triage.botId)
})

test("missing display text and raw identifiers never become author labels", async () => {
  const unnamed = { ...release, name: " " }
  const names = [
    "",
    agent.agentId,
    owner.session,
    owner.server,
    voiceId,
    "Bad\u202ename",
    "x".repeat(129)
  ]
  for (const name of names) {
    const first = [thread(unnamed, { ...agent, name })]
    const { get } = fixture({ first, data: page(message(1), message(2, agent)) })
    const result = await readThread(get, owner, threadId)
    assert.equal(result.title, "Thread with Agent")
    assert.equal(result.peerName, "Agent")
    assert.deepEqual(
      result.messages.map((row) => row.author),
      ["Bot", "Agent"]
    )
  }
})

test("unsafe routes and cursors fail before any request", async () => {
  const { get, calls } = fixture()
  for (const id of ["", "..", "a/b", "id?limit=5", "a".repeat(129), 1]) {
    await assert.rejects(readThread(get, owner, id), /route/)
    for (const key of ["id", "server", "session"]) {
      await assert.rejects(readThread(get, { ...owner, [key]: id }, threadId), /route/)
    }
  }
  for (const cursor of [0, -1, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "3", null, false]) {
    await assert.rejects(readThread(get, owner, threadId, cursor), /cursor/)
  }
  assert.deepEqual(calls, [])
})

test("ambiguous thread IDs or owners cannot authorize a message read", async () => {
  const valid = thread(release, triage)
  const alias = { ...valid, threadId: threadId.toUpperCase() }
  for (const first of [
    null,
    { threads: [valid] },
    [],
    [alias],
    [valid, valid],
    [valid, alias],
    [valid, { threadId }],
    [thread(release)],
    [thread(release, triage, agent)],
    [thread(release, release)],
    [thread(triage, agent)],
    [thread(release, null)],
    [thread(release, { ...agent, agentId: owner.session })],
    [thread(release, { ...triage, botId: owner.id })],
    [thread({ ...release, agentId: "other" }, triage)],
    [thread({ ...release, botId: "other" }, triage)],
    [thread({ ...release, machineId: owner.machine }, triage)],
    [thread({ ...release, kind: "agent" }, triage)],
    [thread(release, { ...agent, botId: "bot" })],
    [thread(release, { ...agent, agentId: "" })],
    [thread(release, { ...agent, machineId: "server/b" })],
    [thread(release, { ...triage, botId: undefined })]
  ]) {
    const { get, calls } = fixture({ first })
    await assert.rejects(readThread(get, owner, threadId), /thread/i, JSON.stringify(first))
    assert.deepEqual(calls, [listPath])
  }
})

test("a lost, duplicated or replaced thread invalidates even an owner-only page", async () => {
  const valid = thread(release, triage)
  for (const last of [
    [],
    [valid, valid],
    [thread({ ...release, machineId: "elsewhere" }, triage)],
    [thread(release, { ...triage, agentId: "other" })],
    [thread(release, { ...triage, botId: "other" })],
    [thread(release, { ...triage, machineId: "elsewhere" })],
    [thread(release, { ...agent, agentId: triage.agentId })]
  ]) {
    const { get, calls } = fixture({ last, data: page(message(1)) })
    await assert.rejects(readThread(get, owner, threadId), /thread/i, JSON.stringify(last))
    assert.deepEqual(calls, [listPath, messagePath, listPath])
  }
})

test("the second roster read waits for messages and detects an in-place peer change", async () => {
  const peer = { ...agent }
  const reading = Promise.withResolvers()
  const response = Promise.withResolvers()
  const first = [thread(release, peer)]
  const { get, calls } = fixture({ first, data: response.promise })

  function observe(path) {
    if (path === messagePath) reading.resolve()
    return get(path)
  }

  const pending = readThread(observe, owner, threadId)
  await reading.promise
  const duringRead = [...calls]
  peer.machineId = "server-c"
  response.resolve(page(message(1)))

  await assert.rejects(pending, /participants changed/)
  assert.deepEqual(duringRead, [listPath, messagePath])
  assert.deepEqual(calls, [listPath, messagePath, listPath])
})

test("every sender must match the full identity of a verified participant", async () => {
  for (const from of [
    null,
    agent,
    { ...triage, kind: "user" },
    { ...triage, agentId: "other" },
    { ...triage, botId: "other" },
    { ...triage, botId: triage.botId.toUpperCase() },
    { ...triage, machineId: owner.server },
    { ...release, machineId: null },
    { ...release, machineId: "foreign" },
    { ...release, botId: triage.botId },
    { ...release, agentId: triage.agentId }
  ]) {
    const { get } = fixture({ data: page(message(1), message(2, from)) })
    await assert.rejects(readThread(get, owner, threadId), /thread/i, JSON.stringify(from))
  }

  const first = [thread(release, agent)]
  for (const machineId of [undefined, "server-c", owner.server]) {
    const data = page(message(1, { ...agent, machineId }))
    const { get } = fixture({ first, data })
    await assert.rejects(readThread(get, owner, threadId), /sender/)
  }
})

test("only a first page with no earlier history can be empty", async () => {
  const { get } = fixture()
  const result = await readThread(get, owner, threadId)
  assert.deepEqual(result.messages, [])
  assert.equal(result.hasMore, false)

  for (const data of [
    null,
    [],
    { messages: [] },
    { messages: null, hasMore: false },
    { messages: [], hasMore: "false" },
    { messages: [], hasMore: true },
    { ...page(), threadId: "other" },
    { ...page(message(1)), working: true }
  ]) {
    const source = fixture({ data })
    await assert.rejects(readThread(source.get, owner, threadId), /page/)
  }
})

test("a page must be continuous and immediately precede the requested sequence", async () => {
  for (const data of [
    page(),
    page(message(5)),
    page(message(3)),
    page(message(4), message(5)),
    page(message(4), message(2)),
    page(message(4), message(4, triage, { id: "another" }))
  ]) {
    const { get } = fixture({ data })
    await assert.rejects(readThread(get, owner, threadId, 5), /sequence/, JSON.stringify(data))
  }
  const gap = fixture({ data: page(message(1), message(3)) })
  await assert.rejects(readThread(gap.get, owner, threadId), /sequence/)
})

test("even a single message must have a positive safe integer sequence", async () => {
  for (const sequence of [0, -1, 1.5, "2", Number.MAX_SAFE_INTEGER + 1, null, NaN]) {
    const { get } = fixture({ data: page(message(1, triage, { sequence })) })
    await assert.rejects(readThread(get, owner, threadId), /identity/, String(sequence))
  }
})

test("one malformed or unrelated message rejects the whole page", async () => {
  for (const fields of [
    { id: "M-1" },
    { id: "m-1" },
    { id: "bad/id" },
    { id: "" },
    { threadId: "other" },
    { threadId: threadId.toUpperCase() },
    { threadId: undefined },
    { sessionId: owner.session },
    { text: {} },
    { text: " \n" },
    { text: "bad\0text" },
    { text: "\ud800" },
    { createdAt: 123 },
    { createdAt: "2026-02-29T00:00:00Z" },
    { createdAt: "2026-01-01T00:00:00" },
    { createdAt: "2026-01-01T24:00:00Z" },
    { createdAt: "2026-01-01T12:00:00+28:00" },
    { createdAt: "2026-01-01T12:00:00." + "1".repeat(64) + "Z" }
  ]) {
    const { get } = fixture({ data: page(message(1), message(2, triage, fields)) })
    await assert.rejects(readThread(get, owner, threadId), /thread/i, JSON.stringify(fields))
  }
})

test("thread pages bound the row count, individual and total UTF-8 bytes", async () => {
  const half = "🌱".repeat(8192)
  const full = half + half
  const messages = Array.from({ length: 32 }, (_, i) => message(i + 1, triage, { text: half }))
  const { get } = fixture({ data: page(...messages) })
  const result = await readThread(get, owner, threadId)
  assert.equal(result.messages.length, 32)
  assert.equal(result.messages[31].text, half)

  const small = Array.from({ length: 33 }, (_, i) => message(i + 1))
  const over = [...messages.slice(1), message(1, release, { text: half + "!" })]
  const tooLong = message(1, release, { text: full + "!" })
  for (const data of [page(...small), page(tooLong), page(...over)]) {
    const source = fixture({ data })
    await assert.rejects(readThread(source.get, owner, threadId), /thread/i)
  }
})
