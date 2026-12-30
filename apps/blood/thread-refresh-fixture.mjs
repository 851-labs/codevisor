import { botSetup } from "./bot-home-fixture.mjs"

export function threadSetup() {
  const home = botSetup()
  const { bot, context, routes } = home
  const threadId = "10000000-0000-4000-8000-000000000000"
  const owner = { kind: "bot", agentId: bot.sessionId, botId: bot.id, name: bot.name }
  const peer = { kind: "bot", agentId: "iris-session", botId: "iris", name: "Iris" }
  const createdAt = bot.createdAt
  const participants = [owner, peer]
  context.items.push({
    id: "event-1",
    sessionId: bot.sessionId,
    sequence: 1,
    role: "user",
    origin: "event",
    createdAt,
    text:
      '<codevisor-event type="thread.message" threadId="' +
      threadId +
      '" from="bot" name="Iris">private</codevisor-event>'
  })
  const messages = []
  function append(text) {
    const sequence = messages.length + 1
    const from = sequence % 2 ? owner : peer
    messages.push({ id: "note-" + sequence, threadId, sequence, from, text, createdAt })
  }
  append("How does the sidebar look?")
  append("The labels fit at both sizes.")
  append("Did you check the keyboard controls?")
  append("Yes. Tab and Escape work in both appearances.")
  const path = "GET /v1/threads/" + threadId + "/messages?limit="
  routes["GET /v1/bots/fern/threads"] = () => ({ status: 200, body: [{ threadId, participants }] })
  routes[path + "1"] = () => ({
    status: 200,
    body: { messages: messages.slice(-1), hasMore: messages.length > 1 }
  })
  routes[path + "32"] = () => ({
    status: 200,
    body: { messages: messages.slice(-2), hasMore: messages.length > 2 }
  })
  routes[path + "32&before=3"] = () => ({
    status: 200,
    body: { messages: messages.slice(0, 2), hasMore: false }
  })
  return {
    ...home,
    path,
    threadId,
    participants,
    messages,
    append,
    route: "bot:fern:" + threadId,
    probe: "@idle:thread:fern:" + threadId
  }
}
