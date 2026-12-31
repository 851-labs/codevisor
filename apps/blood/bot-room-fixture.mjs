import assert from "node:assert/strict"

import { botDirectory } from "./bots.mjs"

const info = { kind: "local", id: "machine", machineId: "verified" }
const route = "sessions/session/conversation?limit=32"
const events = "sessions/session/transcript?limit=32"
const createdAt = "2026-01-01T01:00:00Z"
const identity = { createdAt, serverId: info.id, projectId: "project", workspaceId: "workspace" }

function fixture() {
  const bot = { id: "echo", name: "Echo", isArchived: false, sessionId: "session", ...identity }
  const navigation = {
    projects: [{ id: "project", isBot: true, createdAt }],
    workspaces: [{ ...identity, id: "workspace", mainSessionId: "session", isArchived: false }],
    sessions: [{ ...identity, id: "session", agentSessionId: "private" }]
  }
  const page = {
    messages: [
      { id: "a", sessionId: "session", sequence: 1, sender: "bot", text: "Hello", createdAt }
    ],
    working: false,
    hasMore: false
  }
  const data = {
    navigation,
    bots: [bot],
    "sync/bot-sections": { namespace: "bot-sections", entries: [] },
    [events]: { items: [] },
    [route]: page
  }
  const opened = Promise.withResolvers()
  const calls = []
  const directory = botDirectory(info, async (path) => {
    assert.ok(Object.hasOwn(data, path), "unexpected request " + path)
    calls.push(path)
    if (path === route) opened.resolve()
    return structuredClone(await data[path])
  })
  return { directory, data, calls, bot, navigation, reading: opened.promise }
}

const thread = "10000000-0000-4000-8000-000000000000"
const scope = "bot:echo:" + thread
const endpoint = "threads/" + thread + "/messages?limit=32"

function withThread() {
  const state = fixture()
  const owner = { kind: "bot", agentId: "session", botId: "echo", name: "Echo" }
  const peer = { kind: "bot", agentId: "session-b", botId: "bot-b", name: "Pine" }
  state.data[events].items.push({
    id: "event-0",
    sessionId: "session",
    sequence: 0,
    role: "user",
    origin: "event",
    createdAt,
    text:
      '<codevisor-event type="thread.message" threadId="' +
      thread +
      '" from="bot" name="Pine">private</codevisor-event>'
  })
  state.data["bots/echo/threads"] = [{ threadId: thread, participants: [owner, peer] }]
  const messages = (sequences) =>
    sequences.map((sequence) => ({
      threadId: thread,
      from: sequence % 2 ? owner : peer,
      id: "m" + sequence,
      sequence,
      createdAt,
      text: "note" + sequence
    }))
  state.data[endpoint] = { messages: messages([3, 4]), hasMore: true }
  state.data[endpoint + "&before=3"] = { messages: messages([1, 2]), hasMore: false }
  return { ...state, peer }
}

export { route, events, createdAt, fixture, thread, scope, endpoint, withThread }
