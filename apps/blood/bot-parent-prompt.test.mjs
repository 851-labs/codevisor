import assert from "node:assert/strict"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"

import { botAgentPages } from "./bot-agent-pages.mjs"
import { botSetup } from "./bot-home-fixture.mjs"
import { botReader } from "./bot-reader.mjs"
import { ChatHistory, historyRoute } from "./chat-history.mjs"
import { archivedConversation, conversation } from "./conversation.mjs"
import { promptEcho } from "./delivery-echo.mjs"
import {
  chat,
  createdAt,
  messageId,
  mirrorTranscript,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { liveActions } from "./live.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { serveReader } from "./reader.mjs"
import { runningTurn, stoppableTurn } from "./running-turn.mjs"

const info = { kind: "local", id: "local", machineId: "mac" }
const nestedId = "a2f81010-82a0-4221-a64d-23b0ecbb05a1"
const itemId = "79e4d51c-ffc4-499e-aa84-7c76a899d81e"
const instruction = "Check the sidebar in both appearances."
const notice = { user: false, notice: true, author: "Parent agent", text: instruction }

const userQuote = (id) =>
  '<codevisor-quote role="user" message="' + id + '">Check</codevisor-quote>'

function sender(parent) {
  return { sentByAgentId: parent, sentByAgentMachineId: info.id }
}

function agent(page, parent) {
  setSession(page, {
    createdBy: "agent",
    createdByAgentId: parent,
    createdByAgentMachineId: info.id
  })
  const { detail } = page
  Object.assign(detail.items[0], sender(parent), { id: itemId, messageId, text: instruction })
  detail.items[1].text = "Both layouts look good."
  detail.nextAfter = "after:2"
  mirrorTranscript(detail)
  return detail
}

async function reader(interactive = false) {
  const root = process.platform === "win32" ? "/project" : import.meta.dirname
  const sample = chat(root)
  const { navigation } = sample
  const { bot, register, context, conversation: home } = botSetup()
  const pages = new Map([["/v1/navigation", navigation]])
  register(pages)
  const base = "/v1/sessions/" + bot.sessionId
  pages.set(base + "/conversation?limit=32", home)
  pages.set(base + "/transcript?limit=32", context)

  const child = agent(sample, bot.sessionId)
  const nested = agent(chat(root), sessionId)
  delete nested.session.workspaceId
  Object.assign(nested.session, {
    id: nestedId,
    title: "Contrast",
    agentSessionId: "nested-provider"
  })
  for (const item of nested.items) item.sessionId = nestedId
  navigation.sessions.push(structuredClone(nested.session))
  for (const page of [child, nested]) {
    pages.set("/v1/sessions/" + page.session.id, page)
    pages.set("/v1/sessions/" + page.session.id + "/queue", page.promptQueue)
  }

  async function read(path) {
    const value = pages.get("/v1/" + path)
    assert.ok(value, path)
    return JSON.parse(JSON.stringify(value))
  }
  const rooms = botAgentPages(info, read, new Map())
  const history = new ChatHistory(read, async (route) => (await rooms.snapshot(route)).page)
  let actions
  if (interactive) {
    actions = liveActions({
      info,
      rooms,
      navigation,
      registry: { bind() {} },
      folders: [],
      view: {},
      get: read,
      write: assert.fail
    })
  }
  const { readBot } = await botReader({ info, checkedRead: read }, { rooms })
  async function open(route) {
    const earlier = historyRoute(route)
    const id = earlier?.id ?? route
    if (rooms.offered(id))
      return rooms.open(id, { actions, history, earlier, read, checkMachine() {} })
    return readBot(route)
  }
  async function request(...routes) {
    const output = new PassThrough()
    const chunks = []
    output.on("data", (chunk) => chunks.push(chunk))
    const input = Readable.from([routes.join("\n") + "\n"])
    await serveReader("{}", open, {}, input, output)
    return Buffer.concat(chunks)
      .toString()
      .trim()
      .split("\n")
      .slice(1)
      .map((row) => JSON.parse(row))
  }
  const [list, room] = await request("@bots", "bot:fern")
  assert.equal(list.ok, true)
  assert.equal(room.bot_agents.children[0].id, sessionId)
  return { request, child, nested, bot, rooms, navigation, pages, history }
}

test("the reader renders only inert parent text alongside the child response and human follow-up", async () => {
  const { request, child } = await reader()
  const [prompt, response] = child.items
  const quote = '<codevisor-quote role="assistant" message="source">Both   modes</codevisor-quote>'
  const text = quote + " Check [contrast](./private.md) and ![layout](file:///private.png)."
  Object.assign(prompt, {
    text,
    attachments,
    hasDetails: true,
    textResource: {
      itemId,
      entryKey: "message::" + messageId,
      fields: [
        {
          name: "text",
          encoding: "text",
          sizeBytes: text.length * 2,
          revision: 1,
          generation: 0,
          pageCount: 1
        }
      ]
    }
  })
  child.items.push({
    ...response,
    role: "user",
    id: "follow-up",
    sequence: 3,
    text: "Check spacing too."
  })
  child.nextAfter = "after:3"
  mirrorTranscript(child)
  const [reply] = await request(sessionId)
  assert.equal(reply.bot_agents.active.id, sessionId)
  assert.deepEqual(reply.lines, [
    { ...notice, text: "“Both modes” Check contrast and layout.", position: 1 },
    { user: false, text: response.text, seconds: -1, position: 2 },
    { user: true, text: "Check spacing too.", seconds: -1, position: 3 }
  ])
  assert.deepEqual(reply.links, [])
  assert.doesNotMatch(
    JSON.stringify(reply),
    /private|diagram.png|notes.txt|receipts|outgoing|quotes|message::/
  )
})

test("nested agents display their immediate parent with the server mirror or matching attribution", async () => {
  const { request, nested } = await reader()
  const [child, first] = await request(sessionId, nestedId)
  assert.deepEqual(child.lines[0], { ...notice, position: 1 })
  assert.equal(first.bot_agents.parent.id, sessionId)
  assert.deepEqual(first.lines[0], { ...notice, position: 1 })
  Object.assign(nested.conversation[0], sender(sessionId))
  delete nested.nextAfter
  const [again] = await request(nestedId)
  assert.deepEqual(again.lines[0], notice)
})

test("the reader withholds conflicting, incomplete and nonpublic parent messages", async () => {
  const { request, nested, bot } = await reader()
  await request(sessionId)
  const original = structuredClone(nested)
  for (const change of [
    { sentByAgentId: bot.sessionId },
    { sentByAgentId: sessionId.toUpperCase() },
    { sentByAgentId: nestedId },
    { sentByAgentMachineId: "mac" },
    { sentByAgentMachineId: undefined },
    { sentByAgentId: undefined },
    { role: "assistant" },
    { initiatedBy: "agent" },
    { origin: "event" },
    { attribution: { kind: "app" } },
    { isGenerating: true },
    { metadata: { visibility: "private" } },
    { _meta: { redacted: true } },
    { audience: ["assistant"] },
    { phase: "analysis" },
    { parentToolCallId: "nested" },
    { partial: true },
    {
      textResource: {
        itemId,
        entryKey: "message::" + messageId,
        fields: [{ name: "text", encoding: "text", sizeBytes: 1000 }]
      }
    },
    { text: "<codevisor-event>hidden</codevisor-event>" },
    { text: "<analysis>hidden</analysis>" },
    { text: "Check [link](./broken" },
    { text: "Review\u202e text" },
    { text: "   " }
  ]) {
    Object.assign(nested, structuredClone(original))
    Object.assign(nested.items[0], change)
    mirrorTranscript(nested)
    const [reply] = await request(nestedId)
    assert.deepEqual(
      reply.lines,
      [{ user: false, text: nested.items[1].text, seconds: -1, position: 2 }],
      JSON.stringify(change)
    )
  }
})

test("a mirror may omit the sender pair but cannot independently claim, obscure or alter the prompt", async () => {
  const { request, child, bot } = await reader()
  const [copy] = child.conversation
  for (const change of [
    { sentByAgentId: bot.sessionId },
    { sentByAgentMachineId: info.id },
    sender(nestedId),
    { ...sender(bot.sessionId), sentByAgentMachineId: "remote" },
    { text: "Other" },
    { id: "other" },
    { sessionId: nestedId },
    { messageId: "other" },
    { metadata: { hidden: true } },
    { initiatedBy: "agent" },
    { origin: "event" },
    { attachments }
  ]) {
    child.conversation[0] = { ...copy, ...change }
    const [reply] = await request(sessionId)
    assert.equal(reply.ok, true)
    assert.doesNotMatch(
      JSON.stringify(reply),
      /Parent agent|Check the sidebar/,
      JSON.stringify(change)
    )
  }
  delete child.items[0].sentByAgentId
  delete child.items[0].sentByAgentMachineId
  child.conversation[0] = { ...copy, ...sender(bot.sessionId) }
  const [reply] = await request(sessionId)
  assert.equal(reply.lines.length, 1)
})

test("the verified room reads older transcript items without a conversation mirror", async () => {
  const { request, child, pages } = await reader()
  const prompt = child.items.shift()
  Object.assign(child, { hasMore: true, nextBefore: "2" })
  mirrorTranscript(child)
  pages.set("/v1/sessions/" + sessionId + "/transcript?limit=16&before=2", {
    items: [prompt],
    hasMore: false,
    hasNewer: true,
    nextAfter: "after:1",
    eventCursor: child.eventCursor
  })
  const earlier = "history:" + sessionId + ":2"
  const [tail, page] = await request(sessionId, earlier)
  assert.equal(tail.before, "2")
  assert.equal(page.history_key, tail.history_key)
  assert.deepEqual(page.lines, [{ ...notice, position: 1 }])
  prompt.sentByAgentMachineId = "remote"
  const [changed] = await request(earlier)
  assert.deepEqual(changed.lines, [])
})

test("ordinary and archived conversations never infer parent access from session metadata", async () => {
  const sample = chat()
  const page = agent(sample, "fern-session")
  assert.deepEqual(
    conversation(sample.expected, page).lines.map((line) => line.text),
    [page.items[1].text]
  )
  Object.assign(page.session, { archivedAt: createdAt, isArchived: true })
  assert.deepEqual(
    archivedConversation(page.session, page).map((line) => line.text),
    [page.items[1].text]
  )
})

test("display keeps the original stop-only attribution and never confirms delivery", async () => {
  const { request, child, rooms, navigation } = await reader(true)
  const working = { sidebarState: "inProgress", workingStartedAt: createdAt }
  Object.assign(child.session, working)
  Object.assign(navigation.sessions[0], working)
  Object.assign(child.items[1], { isGenerating: true, turnId: "turn", startedAt: createdAt })
  mirrorTranscript(child)
  const [reply] = await request(sessionId)
  assert.deepEqual(reply.lines, [{ ...notice, position: 1 }])
  if (process.platform !== "win32") assert.ok(reply.stop_ticket)
  assert.equal(reply.queue_ticket, undefined)
  assert.equal(reply.confirmed, undefined)
  assert.equal(reply.receipts, undefined)
  const route = rooms.sessions.get(sessionId)
  assert.ok(stoppableTurn(route, navigation, child))
  assert.equal(runningTurn(route, navigation, child), undefined)
  const entry = { route, ticket: messageId, body: { messageId, text: instruction } }
  assert.equal(promptEcho(entry, child), "conflict")
  child.items[0].sentByAgentId = nestedId
  assert.equal(stoppableTurn(route, navigation, child), undefined)
  child.eventCursor++
  const [changed] = await request(sessionId)
  assert.equal(changed.ok, true)
  assert.equal(changed.stop_ticket, undefined)
  assert.deepEqual(changed.lines, [])
})

test("a changed owner or child identity invalidates the room before display", async () => {
  const { request, child, bot } = await reader()
  child.session.createdByAgentId = nestedId
  const [changed] = await request(sessionId)
  assert.equal(changed.ok, false)
  child.session.createdByAgentId = bot.sessionId
  bot.isArchived = true
  const [archived] = await request(sessionId)
  assert.equal(archived.ok, false)
})

test("history overlap cannot bypass a conflicting mirror or retain a newly hidden prompt", async () => {
  const { request, child, pages } = await reader()
  const [prompt, answer] = child.items
  answer.text = "朝".repeat(11800)
  child.items.push({ ...answer, id: "later", sequence: 3 })
  child.nextAfter = "after:3"
  mirrorTranscript(child)
  const [copy] = child.conversation
  const earlier = "history:" + sessionId + ":3"
  const path = "/v1/sessions/" + sessionId + "/transcript?limit=16&before=3"
  pages.set(path, {
    items: [prompt, answer],
    hasMore: false,
    hasNewer: true,
    nextAfter: "after:2",
    eventCursor: child.eventCursor
  })
  const [tail, first] = await request(sessionId, earlier)
  assert.equal(tail.before, "3")
  assert.deepEqual(first.lines[0], { ...notice, position: 1 })
  copy.initiatedBy = "agent"
  child.eventCursor++
  const [fresh] = await request(sessionId)
  assert.notEqual(fresh.history_key, tail.history_key)
  pages.get(path).eventCursor++
  const [hidden] = await request(earlier)
  assert.deepEqual(
    hidden.lines.map((line) => line.position),
    [2]
  )
})

test("a notice cannot become a quote source by item or outgoing message ID", async () => {
  const { request, child, rooms, history } = await reader()
  child.items.push({
    ...child.items[1],
    id: "human",
    role: "user",
    sequence: 3,
    text: userQuote(itemId) + " " + userQuote(messageId)
  })
  child.nextAfter = "after:3"
  mirrorTranscript(child)
  const [reply] = await request(sessionId)
  const quotes = reply.lines.at(-1).quotes
  assert.equal(quotes.length, 2)
  for (const mark of quotes)
    assert.deepEqual(Object.keys(mark).toSorted(), ["end", "label", "start"])
  const selection = {
    history: reply.history_key,
    position: 1,
    message: itemId,
    user: true,
    excerpt: "Check"
  }
  await assert.rejects(
    history.quoteText(rooms.sessions.get(sessionId), child, [selection]),
    /Quote unavailable/
  )
})

test("a fork offered by the same bot has no parent prompt exception", async () => {
  const { request, child, navigation, bot } = await reader()
  for (const session of [child.session, navigation.sessions[0]]) {
    delete session.createdByAgentId
    delete session.createdByAgentMachineId
    Object.assign(session, {
      createdBy: "user",
      forkedFromAgentId: bot.sessionId,
      forkedFromAgentMachineId: info.id
    })
  }
  const [, reply] = await request("bot:fern", sessionId)
  assert.equal(reply.bot_agents.active.kind, "fork")
  assert.deepEqual(
    reply.lines.map((line) => line.text),
    [child.items[1].text]
  )
})

test("ambiguous prompt identities cannot fall back to a non-paged room", async () => {
  const { request, child } = await reader()
  child.items[1].id = itemId.toUpperCase()
  mirrorTranscript(child)
  const [reply] = await request(sessionId)
  assert.equal(reply.ok, true)
  assert.equal(reply.history_key, undefined)
  assert.doesNotMatch(JSON.stringify(reply), /Parent agent|Check the sidebar/)
})
