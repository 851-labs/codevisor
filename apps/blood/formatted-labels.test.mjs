import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { test } from "node:test"

import { archivedConversation, conversation } from "./conversation.mjs"
import { fileLinks } from "./links.mjs"

const session = {
  id: "chat",
  serverId: "server",
  projectId: "project",
  workspaceId: "workspace",
  createdAt: "start"
}
const archive = { ...session, isArchived: true, archivedAt: "later", agentSessionId: "agent" }
const source = "79e4d51c-ffc4-499e-aa84-7c76a899d81e"
const root = resolve("example")
const link = "[`items[0]`](Array.swift#L3)"

function answer(text, isGenerating = false) {
  return {
    sessionId: session.id,
    id: source,
    role: "assistant",
    phase: "final",
    text,
    isGenerating
  }
}

function stream(text) {
  return conversation(session, { session, items: [answer(text, true)] }, { streaming: true }).lines
}

function archived(text, role = "assistant") {
  return archivedConversation(archive, { session: archive, items: [{ ...answer(text), role }] })
}

function quotes(text, selections) {
  const tags = selections.map(
    (words) => `<codevisor-quote role="assistant" message="${source}">${words}</codevisor-quote>`
  )
  const reply = { sessionId: session.id, role: "user", isGenerating: false, text: tags.join(" ") }
  return conversation(session, { session, items: [answer(text), reply] }).lines[1].quotes
}

test("streaming and archived subscript labels retain formatting without destinations", () => {
  const text = "See " + link + " now. [**Read** ``map[`key`]`` and `行[i][j]`](Map.md)"
  const visible = "See `items[0]` now. **Read** ``map[`key`]`` and `行[i][j]`"
  assert.deepEqual(stream(text), [
    { user: false, text: visible, seconds: -1, message: source, streaming: true }
  ])
  assert.deepEqual(archived(text), [{ user: false, text: visible, seconds: -1 }])
  assert.deepEqual(archived(text, "user"), [{ user: true, text: visible, seconds: -1 }])
})

test("no prefix of a private destination reaches a stream or archived row", () => {
  const start = "See [**Read** `items[0]`]("
  const target = "internal/Private.swift#L32"
  for (let length = 0; length <= target.length; length++) {
    const text = start + target.slice(0, length)
    assert.deepEqual(stream(text), [], text)
    assert.deepEqual(archived(text), [], text)
    assert.deepEqual(archived(text, "user"), [], text)
  }
})

test("an early parenthesis in a malformed archive target cannot expose its suffix", () => {
  const text = "See [`items[0]`](<internal)private.md>)"
  assert.deepEqual(archived(text, "user"), [])
})

test("a completed label cannot excuse ambiguous targets or expose examples as prose", () => {
  for (const unsafe of [
    "[`items[0]`](private\\)suffix)",
    "[`items[0]`](private(nested)",
    "[`items[0]`](<codevisor-quote>)",
    "[`items[0]`](private\u202e)",
    "[`items[0]`][ref]\n[ref]: private.md",
    "[`items[0] [fake](private.md)`](outer.md)",
    "``" + link + "``",
    "~~~md\n" + link + "\n~~~"
  ]) {
    const text = link + "\n" + unsafe
    assert.deepEqual(stream(text), [], unsafe)
    assert.deepEqual(archived(text), [], unsafe)
  }
})

test("settled file registration sees only valid outer labels outside literal code", () => {
  const text = [
    "See " + link + " now. [**Next** `rows[i]`](docs/Next%20step.md)",
    "``[`items[0]`](Example.md)`` `handlers[i](event)`",
    "[`rows[0]`](../private.md) [`rows[1]`](https://example.invalid)",
    "[rows[0]](Nested.md) [``rows[0]`](Mismatch.md)",
    "~~~md",
    "[`items[0]`](Fenced.md)",
    "~~~"
  ].join("\n")
  const { lines } = conversation(session, { session, items: [answer(text)] })
  assert.equal(lines[0].text, text)
  assert.deepEqual(
    fileLinks(root, lines, (path) => path),
    [
      { href: "Array.swift#L3", tab: join(root, "Array.swift"), line: 3 },
      { href: "docs/Next%20step.md", tab: join(root, "docs", "Next step.md"), line: 0 }
    ]
  )
})

test("file targets respect the UTF-8 link and destination byte limits", () => {
  const title = "`" + "é".repeat(762) + "[0]`"
  const path = ("a".repeat(254) + "/").repeat(4) + "file"
  const text = [
    "[" + title + "](one)",
    "[x" + title + "](two)",
    "[`items[0]`](" + path + ")",
    "[`items[0]`](" + path + "x)"
  ].join(" ")
  const links = fileLinks(root, [{ user: false, text }], (file) => file)
  assert.deepEqual(
    links.map(({ href }) => href),
    ["one", path]
  )
})

test("quote excerpts cross styled subscripts and cannot bind the raw markup or target", () => {
  const lead = "Choose the matching symbol. ".repeat(3)
  const target = "private/Array.swift#L3"
  const text = lead + "See [**first** `items[0]`](" + target + ") now"
  const visible = lead + "See first items[0] now"
  const [shown, raw, hidden] = quotes(text, [visible, text, target])
  assert.equal(shown.excerpt, visible)
  assert.equal(raw.truncated, true)
  assert.equal(hidden.truncated, true)
})

test("a lone backtick allows a later quoted link while paired ticks keep it literal", () => {
  const text = "A stray ` before [**Guide**](Guide.md) here"
  const [shown, hidden] = quotes(text, ["A stray ` before Guide here", "Guide.md"])
  assert.equal(shown.source, source)
  assert.equal(shown.truncated, undefined)
  assert.equal(hidden.truncated, true)
  const [literal] = quotes(text + "`", ["before Guide here"])
  assert.equal(literal.truncated, true)
})

test("a literal example in a code label can only register the enclosing file", () => {
  for (const code of ["x](inner.md)", "[x](inner.md)"]) {
    const text = "[`" + code + "`](outer.md) and [next](real.md)"
    const lines = [{ user: false, text }]
    assert.deepEqual(
      fileLinks(root, lines, (file) => file).map((entry) => entry.href),
      ["outer.md", "real.md"]
    )
    assert.deepEqual(stream(text), [])
    assert.deepEqual(archived(text), [])
  }
})

test("a stray tick in one label leaves the following code link independent", () => {
  const text = "[`unclosed](first.md) then [`next`](second.md)"
  assert.deepEqual(
    fileLinks(root, [{ user: false, text }], (file) => file).map((entry) => entry.href),
    ["first.md", "second.md"]
  )
})
