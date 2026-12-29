import assert from "node:assert/strict"
import { test } from "node:test"

import { archivedConversation, conversation } from "./conversation.mjs"
import { quotedPrompt } from "./quote-tags.mjs"

const session = {
  id: "chat",
  serverId: "local",
  workspaceId: "w",
  projectId: "p",
  createdAt: "start"
}
const target = "ab08ef4e-18b3-408d-a387-ed158ddd3111"
const message = "9ecaf6e9-be88-45d6-b9d2-71c0bf7cab31"
const promptId = "e65b3e9a-5362-49f7-8bc1-f700122ec761"
const display = (text) => text

function tag(role, id, body) {
  return `<codevisor-quote role="${role}" message="${id}" sent="private timestamp">${body}</codevisor-quote>`
}

test("history adds only a canonical reference and role to a visible badge", () => {
  const title = "🌱".repeat(80)
  const text = tag("assistant", target.toUpperCase(), title + " undisplayed body")
  const label = title + "…"
  const badge = { start: 0, end: Buffer.byteLength(`“${label}”`), label }

  for (const options of [undefined, { history: false }, { history: "true" }]) {
    const prompt = quotedPrompt(text, display, options)
    assert.deepEqual(prompt.quotes[0].mark, badge)
  }

  const prompt = quotedPrompt(text, display, { history: true })
  assert.equal(prompt.text, `“${label}”`)
  assert.deepEqual(prompt.quotes[0].mark, { ...badge, target, role: "assistant" })
})

test("legacy aliases stay private and cannot become pending history targets", () => {
  const alias = "legacy&amp;&quot;prompt"
  const text = tag("user", alias, "one") + tag("user", target + "x", "two")
  const prompt = quotedPrompt(text, display, { history: true })
  const [first, second] = prompt.quotes
  assert.deepEqual(first.mark, { start: 0, end: 9, label: "one" })
  assert.deepEqual(second.mark, { start: 9, end: 18, label: "two" })
  assert.equal(quotedPrompt(tag("tool", target, "one"), display, { history: true }), undefined)
})

test("workspace paging keeps the outgoing reference separate from its verified same-page source", () => {
  const exact = "one\t two"
  const text = tag("user", target, exact) + tag("user", target, "unverified  words")
  const user = { sessionId: session.id, role: "user", isGenerating: false }
  const items = [
    { ...user, id: message, sequence: 11, messageId: target, text: exact },
    { ...user, id: promptId, sequence: 13, text }
  ]
  const page = { session, items, hasMore: true }
  const { lines } = conversation(session, page, { positions: true })
  const first = { start: 0, end: 13, label: "one two" }
  const second = { start: 13, end: 35, label: "unverified words" }
  const reference = { target, role: "user" }

  assert.deepEqual(lines[1].quotes, [
    { ...first, ...reference, source: message, excerpt: exact },
    { ...second, ...reference, source: message, truncated: true }
  ])

  const tail = { ...page, items: items.slice(1) }
  const pending = conversation(session, tail, { positions: true }).lines[0]
  assert.deepEqual(pending, {
    message: promptId,
    position: 13,
    user: true,
    seconds: -1,
    text: "“one two”“unverified words”",
    quotes: [
      { ...first, ...reference },
      { ...second, ...reference }
    ]
  })
  assert.deepEqual(conversation(session, tail).lines[0].quotes, [first, second])

  const archive = { ...session, isArchived: true, archivedAt: "later", agentSessionId: "agent" }
  const archived = archivedConversation(archive, { ...tail, session: archive })
  assert.deepEqual(archived[0].quotes, [first, second])
})
