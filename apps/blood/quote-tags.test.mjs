import assert from "node:assert/strict"
import { test } from "node:test"

import { conversation } from "./conversation.mjs"

const session = {
  id: "chat",
  serverId: "server",
  projectId: "p",
  workspaceId: "w",
  createdAt: "start"
}
const source = "79e4d51c-ffc4-499e-aa84-7c76a899d81e"

function quotedLine(text, bodies, role = "assistant") {
  const item = { sessionId: session.id, isGenerating: false }
  const tag = (body) =>
    `<codevisor-quote role="${role}" message="${source}">${body}</codevisor-quote>`
  const items = [
    { ...item, id: source, role, text },
    { ...item, id: "reply", role: "user", text: bodies.map(tag).join(" ") }
  ]
  return conversation(session, { session, items }).lines[1]
}

test("hidden destinations, fence headers and bidi controls cannot extend a bound badge", () => {
  const link = "a".repeat(81)
  const info = "b".repeat(81)
  const unsafe = "c".repeat(81) + "\u202e"
  const text = unsafe + "\n[link](" + link + ")\n```" + info
  for (const words of [link, info, unsafe]) {
    const [mark] = quotedLine(text, [words]).quotes
    assert.equal(mark.source, source)
    assert.equal(mark.excerpt, undefined)
    assert.equal(mark.truncated, true)
  }
})

test("a nested destination is opaque while words after the link remain available", () => {
  const after = "after".repeat(22)
  const hidden = "hidden".repeat(16)
  const text = "[details](https://example.invalid/a(b)/" + hidden + ") " + after
  const { quotes } = quotedLine(text, [hidden, after])
  assert.equal(quotes[0].truncated, true)
  assert.equal(quotes[0].excerpt, undefined)
  assert.equal(quotes[1].excerpt, after)
})

test("an excerpt cannot end in the middle of a rendered grapheme", () => {
  const partial = "a".repeat(81)
  const { quotes } = quotedLine(partial + "\u0301", [partial])
  assert.equal(quotes[0].truncated, true)
  assert.equal(quotes[0].excerpt, undefined)
})

test("equal badges retain the whitespace that selects the later rendered phrase", () => {
  const exact = "one\t \u00a0two"
  const line = quotedLine("one two; **one**\t \u00a0two", [exact, "one two"])
  assert.equal(line.text, "“one two” “one two”")
  assert.deepEqual(line.quotes, [
    { start: 0, end: 13, label: "one two", source, excerpt: exact },
    { start: 14, end: 27, label: "one two", source }
  ])
})

test("legacy delimiters leave the selected indentation and CRLF inside a literal user quote", () => {
  const exact = "  **one**\r\n\ttwo "
  const line = quotedLine("**one** two then" + exact, ["\n" + exact + "\n"], "user")
  assert.equal(line.text, "“**one** two”")
  assert.equal(line.quotes[0].excerpt, exact)
})

test("a long word crosses bold and a link label without copying the destination", () => {
  const prefix = "a".repeat(78)
  const text = prefix + "**blue**berries [grow](private.md) in `shade`"
  const words = prefix + "blueberries grow in shade"
  const line = quotedLine(text, [words])
  assert.equal(line.quotes[0].label, prefix + "bl…")
  assert.equal(line.quotes[0].excerpt, words)
  assert.equal(JSON.stringify(line).includes("private.md"), false)
})

test("folded selections cross blocks while code stays literal and fence metadata stays hidden", () => {
  const lead = "a".repeat(81)
  const text = "# " + lead + "\n---\n- _old_ ~~new~~\n~~~private\n **raw**\n~~~"
  const words = lead + " old new **raw**"
  const line = quotedLine(text, [words, lead + " old new private **raw**"])
  assert.equal(line.quotes[0].excerpt, words)
  assert.equal(line.quotes[1].truncated, true)
  assert.equal(JSON.stringify(line).includes("private"), false)
})

test("a folded selection with competing passages keeps only the jump to the message", () => {
  const line = quotedLine("one two then one\ttwo", ["one  two"])
  assert.deepEqual(line.quotes, [{ start: 0, end: 13, label: "one two", source, truncated: true }])
})

test("a 4097-byte quote cannot borrow a matching literal ellipsis from the source", () => {
  const stem = "a".repeat(79)
  const literal = stem + "…"
  const oversized = stem + " " + "🌿".repeat(1004) + "!"
  const line = quotedLine(literal + "\n\n" + oversized, [oversized, literal])
  assert.equal(line.text, "“" + literal + "” “" + literal + "”")
  assert.deepEqual(line.quotes, [
    { start: 0, end: 88, label: literal, source, truncated: true },
    { start: 89, end: 177, label: literal, source }
  ])
})

test("a short label can use the entire excerpt budget preserving exact whitespace", () => {
  const exact = "a" + "\t".repeat(4094) + "b"
  const later = "c  d"
  const line = quotedLine(exact + " then c d then " + later, [exact, later])
  assert.equal(line.quotes[0].excerpt, exact)
  assert.deepEqual(line.quotes[1], { start: 10, end: 19, label: "c d", source, truncated: true })
})

test("quotes can target literal subscript calls in inline and listed code", () => {
  const text =
    "Use `handlers[i](event)`.\n- ~~~py\n  if rows[0]:\n      handlers[i](TOKEN)\n  ~~~\n- Done"
  const words = ["handlers[i](event)", "if rows[0]: handlers[i](TOKEN)", "handlers[i](TOKEN) Done"]
  const line = quotedLine(text, words)
  assert.deepEqual(
    line.quotes.map((quote) => quote.truncated ?? false),
    [false, false, false]
  )
})

test("bound excerpts match the visible words of formatted link labels only", () => {
  const phrase = "How to grow a cactus in a glass house. ".repeat(3)
  const text = phrase + "Open [the **garden** `guide.md`](hidden/Notes.md#L17) now"
  const visible = phrase + "Open the garden guide.md now"
  const { quotes } = quotedLine(text, [visible, text, phrase + "Open hidden/Notes.md#L17 now"])
  assert.equal(quotes[0].excerpt, visible)
  assert.equal(quotes[1].excerpt, undefined)
  assert.equal(quotes[2].excerpt, undefined)
})
