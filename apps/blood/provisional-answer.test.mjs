import assert from "node:assert/strict"
import { test } from "node:test"

import { ChatHistory } from "./chat-history.mjs"
import { readChatPage } from "./chat-page.mjs"
import { conversation } from "./conversation.mjs"
import { chat, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { Delivery } from "./delivery.mjs"
import { startTurn } from "./queue-fixture.mjs"
import { TurnProgress } from "./turn-progress.mjs"

const draft = "Let me check 🌿."
const itemId = "1a53c958-5294-4bd1-a112-7854b6929154"
const detailsPath = "sessions/" + sessionId + "/transcript/" + itemId + "/details?after=latest"
const step = { kind: "execute", text: "Running a command" }
const inactive = { offer: () => undefined }

function fixture(text = draft) {
  const state = chat()
  startTurn(state)
  const { detail, navigation, expected } = state
  detail.stateUpdates = []
  const item = detail.items.at(-1)
  delete item.phase
  item.revision = 4
  const data = { itemId, revision: 4, eventCursor: 70, entries: [] }
  const reads = []
  const progress = new TurnProgress(async (path) => {
    reads.push(path)
    return structuredClone(data)
  })
  const delivery = new Delivery({})
  const actions = {
    delivery,
    questions: inactive,
    queue: inactive,
    stops: inactive,
    config: inactive
  }
  const options = {
    actions,
    progress,
    focused: true,
    history: new ChatHistory(),
    read: async () => [],
    checkMachine: async () => {},
    pictures: { offer() {} },
    inspector: { links: () => [] }
  }
  function open(changes) {
    return readChatPage(expected, navigation, detail, { ...options, ...changes })
  }
  const sample = { ...state, item, data, reads, open, options }
  publish(sample, text, "m1", 68)
  return sample
}

function publish({ item, data, detail }, text, messageId, position, generation = 0) {
  const revision = data.eventCursor
  const key = messageId ?? "text:" + position
  const entryKey = messageId ? "message::" + messageId : key
  const field = {
    name: "text",
    revision,
    encoding: "text",
    sizeBytes: text.length * 2,
    pageCount: Math.ceil(text.length / 8192),
    generation
  }
  const textResource = { itemId, entryKey, fields: [field] }
  Object.assign(item, {
    messageId: key,
    text,
    textResource,
    textPosition: position,
    textGeneration: generation,
    textRevision: revision
  })
  mirrorTranscript(detail)
  const payload = {
    sessionUpdate: "agent_message_patch",
    chatItemId: itemId,
    messageId: key,
    text,
    offset: 0,
    totalLength: text.length,
    generation,
    statePosition: position,
    stateRevision: revision,
    detailResource: structuredClone(textResource)
  }
  const entry = { key: entryKey, position, revision, payload }
  data.entries = data.entries.filter((row) => row.key !== entryKey)
  data.entries.push(entry)
}

function advance({ detail, data, item, navigation }) {
  navigation.eventCursor++
  data.revision = ++item.revision
  data.eventCursor = ++detail.eventCursor
  return data.eventCursor
}

function tool(position, extra = {}) {
  const toolCallId = "call-" + position
  const payload = {
    sessionUpdate: "tool_call",
    toolCallId,
    kind: "execute",
    title: "Private title",
    rawInput: { command: "private command" },
    status: "in_progress",
    isSnapshot: true,
    statePosition: position,
    stateRevision: position,
    ...extra
  }
  return { key: "tool:" + toolCallId, position, revision: position, payload }
}

function stream(text) {
  return { user: false, text, seconds: -1, message: itemId, streaming: true, position: 2 }
}

function withheld(reply, reason) {
  assert.ok(reply.ok, reason)
  assert.ok(!reply.lines.some((line) => line.streaming), reason)
  assert.ok(!JSON.stringify(reply).includes(draft), reason)
}

test("a plain live message streams through normal reads without granting follow-up actions", async () => {
  const state = fixture()
  const { detail, expected, open, reads } = state
  const before = structuredClone(detail)
  assert.equal(detail.items.at(-1).hasDetails, false)
  const first = await open()
  assert.deepEqual(first.lines.at(-1), stream(draft))
  assert.equal(first.following, true)
  assert.equal(first.queue_ticket, undefined)
  assert.equal(first.ticket, undefined)
  assert.equal(first.read_sequence, undefined)
  assert.equal(first.progress, undefined)
  assert.deepEqual(detail, before)
  assert.deepEqual((await open()).lines, first.lines)
  assert.deepEqual(reads, [detailsPath])

  const options = { streaming: true, provisional: true }
  withheld(conversation(expected, detail, options))
  assert.doesNotMatch(
    JSON.stringify(first),
    /agent_message_patch|message::|detailResource|stateRevision/
  )
})

test("a later tool replaces a draft, another answer streams, then asserted final survives tools", async () => {
  const state = fixture()
  const { data, item, open, reads } = state
  assert.deepEqual((await open()).lines.at(-1), stream(draft))
  item.hasDetails = true
  data.entries.push(tool(advance(state)))
  const working = await open()
  withheld(working)
  assert.deepEqual(working.progress.steps, [step])
  assert.doesNotMatch(JSON.stringify(working), /Private title|private command|call-71/)

  publish(state, "Tests pass.", "m2", advance(state))
  assert.deepEqual((await open()).lines.at(-1), stream("Tests pass."))
  data.entries.push(tool(advance(state), { hidden: true }))
  const hidden = await open()
  assert.equal(hidden.lines.length, 1)
  assert.deepEqual(hidden.progress.steps, [step])
  assert.doesNotMatch(JSON.stringify(hidden), /Tests pass|call-73/)

  advance(state)
  item.phase = "final"
  const final = await open()
  assert.deepEqual(final.lines.at(-1), stream("Tests pass."))
  assert.equal(final.progress, undefined)
  assert.equal(reads.length, 4)
})

test("anonymous chunks and rewrites preserve position, UTF-16 length and inert labels", async () => {
  const state = fixture()
  state.data.entries = []
  publish(state, "See [notes](./internal.md) 🌿", undefined, 68)
  const first = await state.open()
  assert.deepEqual(first.lines.at(-1), stream("See notes 🌿"))
  assert.doesNotMatch(JSON.stringify(first), /internal.md/)
  advance(state)
  const text = "🌿" + "x".repeat(9000)
  publish(state, text, undefined, 68, 1)
  assert.deepEqual((await state.open()).lines.at(-1), stream(text))
})

test("read-only clients, frames and stale delivery cursors cannot stream", async () => {
  const { open, reads, options, detail, expected, item } = fixture()
  withheld(await open({ actions: undefined }))
  withheld(await open({ frame: {} }))
  assert.deepEqual(reads, [])
  await options.actions.delivery.reconcile(expected, { ...detail, eventCursor: 71 })
  withheld(await open())
  item.phase = "final"
  withheld(await open())
  withheld(await open({ frame: {} }))
})

test("an updated cursor needs new details even at an unchanged item revision", async () => {
  const { open, reads, data, detail } = fixture()
  assert.deepEqual((await open()).lines.at(-1), stream(draft))
  detail.eventCursor++
  withheld(await open())
  data.eventCursor++
  assert.deepEqual((await open()).lines.at(-1), stream(draft))
  assert.deepEqual(reads, [detailsPath, detailsPath, detailsPath])
})

test("a changed turn or changed text at the same cursor cannot reuse an earlier confirmation", async () => {
  const state = fixture()
  assert.deepEqual((await state.open()).lines.at(-1), stream(draft))
  state.item.text = "x".repeat(draft.length)
  mirrorTranscript(state.detail)
  withheld(await state.open())
  state.item.text = draft
  state.item.turnId = "new-turn"
  mirrorTranscript(state.detail)
  state.data.entries = []
  withheld(await state.open())
  assert.equal(state.reads.length, 2)
})

test("only a complete public mirrored generating turn can initiate a text-only lookup", async () => {
  for (const change of [
    ({ detail }) => delete detail.conversation,
    ({ detail }) => (detail.conversation.at(-1).text = "different"),
    ({ detail }) => (detail.conversation.at(-1).private = true),
    ({ detail }) => (detail.hasNewer = true),
    ({ detail }) => (detail.pendingQuestion = {}),
    ({ detail }) => (detail.session.metadata = { isSecret: true }),
    ({ navigation }) => (navigation.sessions[0].agentSessionId = "stale"),
    ({ navigation }) => (navigation.sessions[0].secret = true),
    ({ item }) => delete item.turnId,
    ({ item }) => (item.phase = "commentary"),
    ({ item }) => (item.phase = null),
    ({ item }) => (item.parentToolCallId = "parent"),
    ({ item }) => (item._meta = { codevisorSubagent: {} }),
    ({ item }) => (item._meta = { confidential: true }),
    ({ item }) => (item.hidden = true),
    ({ item }) => (item.isSecret = true),
    ({ item }) => (item.incomplete = true),
    ({ item }) => (item.metadata = { phase: "commentary" }),
    ({ item }) => (item.subagentId = "child"),
    ({ item }) => (item.revision = -1),
    ({ item }) => delete item.textPosition,
    ({ item }) => (item.textPosition = 71),
    ({ item }) => delete item.textGeneration,
    ({ item }) => delete item.textRevision,
    ({ item }) => delete item.textResource,
    ({ item }) => (item.textResource.entryKey = "imported-text"),
    ({ item }) => (item.textResource.itemId = "other"),
    ({ item }) => (item.textResource.metadata = { sensitive: true }),
    ({ item }) => (item.textResource.fields[0].private = true),
    ({ item }) => (item.textResource.fields[0].secret = true),
    ({ item }) => (item.textResource.fields[0].generation = 1),
    ({ item }) => (item.textResource.fields[0].revision = 69),
    ({ item }) => (item.textResource.fields[0].sizeBytes = Buffer.byteLength(draft)),
    ({ item }) => (item.textResource.fields[0].pageCount = 0),
    ({ item }) => delete item.textResource.fields[0].pageCount
  ]) {
    const state = fixture()
    change(state)
    withheld(await state.open(), String(change))
    assert.deepEqual(state.reads, [], String(change))
  }
})

test("details must identify this exact patch at the unfiltered end of the latest page", async () => {
  for (const change of [
    ({ data }) => data.eventCursor++,
    ({ data }) => data.revision++,
    ({ data }) => (data.itemId = "other"),
    ({ data }) => (data.sessionId = "other"),
    ({ data }) => (data.nextAfter = "later"),
    ({ data }) => (data.partial = true),
    ({ data }) => (data.isSensitive = true),
    ({ data }) => (data.entries = []),
    ({ data }) => data.entries.unshift(tool(69)),
    ({ data, entry }) => data.entries.push(entry),
    ({ entry }) => (entry.position = 67),
    ({ entry }) => (entry.revision = 69),
    ({ entry }) => (entry.key = "message:child:m1"),
    ({ entry }) => (entry.hidden = true),
    ({ entry }) => (entry._meta = { secret: true }),
    ({ patch }) => (patch.chatItemId = "other"),
    ({ patch }) => delete patch.chatItemId,
    ({ patch }) => (patch.messageId = "m2"),
    ({ patch }) => (patch.sessionUpdate = "agent_thought_chunk"),
    ({ patch }) => (patch.phase = "commentary"),
    ({ patch }) => (patch.phase = "final"),
    ({ patch }) => (patch.parentToolCallId = "parent"),
    ({ patch }) => (patch._meta = { codevisorSubagent: {} }),
    ({ patch }) => (patch.secret = true),
    ({ patch }) => (patch.text = "x".repeat(draft.length)),
    ({ patch }) => (patch.totalLength = draft.match(/./gu).length),
    ({ patch }) => (patch.offset = 1),
    ({ patch }) => (patch.statePosition = 67),
    ({ patch }) => (patch.stateRevision = 69),
    ({ patch }) => (patch.generation = 1),
    ({ patch }) => delete patch.detailResource,
    ({ patch }) => (patch.detailResource.entryKey = "message::other"),
    ({ patch }) => (patch.detailResource.fields[0].revision = 69),
    ({ patch }) => (patch.detailResource.fields[0].sizeBytes += 2),
    ({ patch }) => (patch.detailResource.fields[0].hidden = true)
  ]) {
    const state = fixture()
    const entry = state.data.entries[0]
    change({ data: state.data, entry, patch: entry.payload })
    withheld(await state.open(), String(change))
    assert.deepEqual(state.reads, [detailsPath], String(change))
  }
})

test("a matching patch never makes credentials, hidden markers or unfinished links streamable", async () => {
  for (const text of [
    "  ",
    "API_KEY=example",
    "Authorization: Bearer example",
    "SECRET draft",
    "analysis: draft",
    "secret: example",
    "part <codevi",
    "part &amp;lt;codevisor-event>",
    "part <codevisor-quote>",
    "part [link](./private",
    "part \u202e",
    "part \u0000"
  ]) {
    withheld(await fixture(text).open(), text)
  }
})

test("a single lookup supplies public steps and refuses a contradictory commentary patch", async () => {
  const state = fixture()
  state.item.hasDetails = true
  state.data.entries.unshift(tool(64))
  state.data.entries.at(-1).payload.phase = "commentary"
  const reply = await state.open()
  withheld(reply)
  assert.deepEqual(reply.progress.steps, [step])
  assert.deepEqual(state.reads, [detailsPath])
})

test("a later update to an earlier tool makes the text snapshot ambiguous", async () => {
  const state = fixture()
  state.item.hasDetails = true
  const earlier = tool(64)
  state.data.entries.unshift(earlier)
  assert.deepEqual((await state.open()).lines.at(-1), stream(draft))
  earlier.revision = advance(state)
  earlier.payload.stateRevision = earlier.revision
  const reply = await state.open()
  withheld(reply)
  assert.deepEqual(reply.progress.steps, [step])
})

test("an older details cursor is compatible with a complete newest patch", async () => {
  const state = fixture()
  state.item.hasDetails = true
  const entries = Array.from({ length: 31 }, (_, i) => tool(i + 4, { status: "completed" }))
  state.data.entries.unshift(...entries)
  state.data.previousBefore = Buffer.from(
    JSON.stringify({ position: 4, key: "tool:call-4", reverse: true })
  ).toString("base64url")
  const reply = await state.open()
  assert.deepEqual(reply.lines.at(-1), stream(draft))
  assert.deepEqual(state.reads, [detailsPath])
  assert.doesNotMatch(JSON.stringify(reply), /private command|Private title|call-4/)
})

test("a hidden child after the patch vetoes promotion even when progress filters it out", async () => {
  const state = fixture()
  state.item.hasDetails = true
  state.data.entries.push(tool(advance(state), { parentToolCallId: "parent" }))
  for (let i = 0; i < 2; i++) {
    const reply = await state.open()
    withheld(reply)
    assert.equal(reply.progress, undefined)
  }
  assert.deepEqual(state.reads, [detailsPath])
})

test("a stale proof cannot move to another page or survive a newer tool read", async () => {
  const state = fixture()
  const { expected, navigation, detail, options } = state
  await state.open()
  const provisional = options.progress.provisional(expected, navigation, detail)
  const live = { streaming: true, provisional }
  assert.equal(conversation(expected, detail, live).lines.at(-1).text, draft)
  withheld(conversation(expected, structuredClone(detail), live))
  const next = fixture()
  next.item.hasDetails = true
  next.data.entries.push(tool(advance(next)))
  Object.assign(state.data, next.data)
  const current = await options.progress.latest(expected, next.navigation, next.detail, {
    streaming: true
  })
  assert.deepEqual(current.steps, [step])
  withheld(conversation(expected, detail, live))
})

test("a pending read cannot restore a draft after the owner changed", async () => {
  const state = fixture()
  const started = Promise.withResolvers()
  const response = Promise.withResolvers()
  const progress = new TurnProgress(() => {
    started.resolve()
    return response.promise
  })
  const pending = state.open({ progress })
  await started.promise
  state.navigation.sessions[0].agentSessionId = "replacement"
  response.resolve(state.data)
  withheld(await pending)
})

test("a delayed patch cannot supersede a newer tool snapshot", async () => {
  const state = fixture()
  const next = fixture()
  next.item.hasDetails = true
  next.data.entries.push(tool(advance(next)))
  const started = Promise.withResolvers()
  const response = Promise.withResolvers()
  let reads = 0
  const progress = new TurnProgress(() => {
    if (++reads > 1) return next.data
    started.resolve()
    return response.promise
  })
  const pending = state.open({ progress })
  await started.promise
  const current = await progress.latest(state.expected, next.navigation, next.detail, {
    streaming: true
  })
  assert.deepEqual(current.steps, [step])
  response.resolve(state.data)
  withheld(await pending)
})

test("an unavailable details endpoint fails closed and retries on a later poll", async () => {
  const state = fixture()
  let reads = 0
  const progress = new TurnProgress(() => {
    if (++reads === 1) throw new Error("Unavailable")
    return state.data
  })
  withheld(await state.open({ progress }))
  assert.deepEqual((await state.open({ progress })).lines.at(-1), stream(draft))
})

test("explicit final still streams independently unless its source is restricted", async () => {
  for (const mark of [
    ({ item }) => (item.secret = true),
    ({ item }) => (item.textResource.fields[0].incomplete = true),
    ({ item }) => (item.textResource.meta = { isSensitive: true }),
    ({ detail }) => (detail.conversation.at(-1).subagentId = "child"),
    ({ detail }) => (detail.session.metadata = { hidden: true })
  ]) {
    const state = fixture()
    state.item.phase = "final"
    assert.deepEqual((await state.open()).lines.at(-1), stream(draft))
    mark(state)
    withheld(await state.open(), String(mark))
    assert.deepEqual(state.reads, [])
  }
})

test("a changed draft cannot substitute for the snapshot that started the details read", async () => {
  const state = fixture()
  const progress = new TurnProgress(() => {
    publish(state, "Unverified replacement", "m1", 68)
    return state.data
  })
  withheld(await state.open({ progress }))
})

test("successive complete patches grow one provisional line at its original position", async () => {
  const state = fixture("Let")
  assert.deepEqual((await state.open()).lines.at(-1), stream("Let"))
  advance(state)
  publish(state, draft, "m1", 68)
  const next = await state.open()
  assert.equal(next.lines.length, 2)
  assert.deepEqual(next.lines.at(-1), stream(draft))
})
