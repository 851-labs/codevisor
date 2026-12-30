import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { test } from "node:test"

import { archivedConversation, conversation, progressText } from "./conversation.mjs"
import { fileLinks } from "./links.mjs"
import { answerLabels } from "./markdown-links.mjs"
import { createQuoteBinder, selectedQuote } from "./quote-tags.mjs"

const message = "79e4d51c-ffc4-499e-aa84-7c76a899d81e"
const session = {
  id: "chat",
  serverId: "server",
  projectId: "project",
  workspaceId: "workspace",
  createdAt: "start"
}
const archive = {
  ...session,
  isArchived: true,
  archivedAt: "later",
  agentSessionId: "agent"
}

function answer(text, isGenerating) {
  return {
    sessionId: session.id,
    id: message,
    role: "assistant",
    phase: "final",
    text,
    isGenerating
  }
}

function archived(text) {
  const page = { session: archive, items: [answer(text, false)] }
  return archivedConversation(archive, page).map((line) => line.text)
}

function registered(text) {
  const paths = []
  fileLinks(resolve("example"), [{ user: false, text }], (path) => {
    paths.push(path)
    return path
  })
  return paths
}

test("quoted code stays intact between inert labels in streaming and archive text", () => {
  const code = [
    "  > > ~~~~py",
    ">> if rows[0]:",
    ">>",
    "> >     handlers[i](event)",
    ">> ~~~",
    ">> ```",
    ">> ~~~~ extra",
    "> > ~~~~~\t"
  ].join("\n")
  const text = "[Start](first.md)\n" + code + "\n> [End](last.md)"
  const visible = "Start\n" + code + "\n> End"
  const page = { session, items: [answer(text, true)] }
  const { lines } = conversation(session, page, { streaming: true })
  assert.deepEqual(
    lines.map((line) => line.text),
    [visible]
  )
  assert.deepEqual(archived(text), [visible])
})

test("only prose registers files around quoted examples, extra markers and shorter closers", () => {
  const text = [
    "[First](a.md)",
    ">````md [info](header.md)",
    "> [demo](example.md)",
    ">> ````",
    "> ```",
    "> ~~~~",
    "> ```` tail",
    "> | [ghost](table.md) |",
    "> | --- |",
    "> handlers[key](event)",
    ">  `````  ",
    "> [Second](b.md)"
  ].join("\r\n")
  const root = resolve("example")
  assert.deepEqual(registered(text), [join(root, "a.md"), join(root, "b.md")])
})

test("a missing quote level ends the fence before the first outside line", () => {
  const text = [
    ">>~~~",
    "> > [example](nested.md)",
    "> [Outer](outer.md)",
    ">~~~",
    "> [example](inner.md)",
    "",
    "> [Next](next.md)",
    ">~~~",
    ">[example](open.md)",
    "[Outside](outside.md)"
  ].join("\n")
  const root = resolve("example")
  const files = ["outer.md", "next.md", "outside.md"]
  assert.deepEqual(
    registered(text),
    files.map((file) => join(root, file))
  )
})

test("selections and bound excerpts see literal rows without the fence margin", () => {
  const code = "  **literal**  \n\n\t`raw`\n> more\nhandlers[i](event)"
  const text = [
    ">>  ```private",
    "> >    **literal**  ",
    ">>",
    ">>  \t`raw`",
    ">>  > more",
    "> > handlers[i](event)",
    ">>```",
    "See [notes](hidden.md)"
  ].join("\r\n")
  const line = { message, text }
  const excerpt = code + "\n\nSee notes"
  const tag = `<codevisor-quote role="assistant" message="${message.toUpperCase()}">`
  assert.equal(selectedQuote(line, excerpt), tag + excerpt + "</codevisor-quote>")
  const mark = { label: "**literal** `raw` > more handlers[i](event) See notes" }
  createQuoteBinder()({ mark, exact: excerpt }, line)
  assert.equal(mark.excerpt, excerpt)
  for (const hidden of ["private", "hidden.md", ">>", "literal\n\nraw"]) {
    assert.throws(() => selectedQuote(line, hidden), /Quote text changed/u)
  }
})

test("open quoted code preserves calls but never publishes incomplete or ambiguous targets", () => {
  const prefix = ">\t~~~js\n> handlers[i](event)"
  assert.equal(progressText(prefix), prefix)
  assert.deepEqual(archived(prefix), [prefix])
  const target = "private/Guide.md#L7"
  for (let end = 0; end <= target.length; end++) {
    const text = prefix + "\n> [guide](" + target.slice(0, end)
    assert.equal(progressText(text), undefined)
    assert.deepEqual(archived(text), [])
  }
  const unsafe = ["[guide](" + target + ")", "[ref]: ./private", "if rows[id]: https://private"]
  for (const row of unsafe) {
    const text = prefix + "\n> " + row + "\n> ~~~"
    assert.equal(progressText(text), undefined)
    assert.deepEqual(archived(text), [])
  }
})

test("non-strict answer labels preserve quoted examples while projecting nearby prose", () => {
  const code = "> ~~~js\n> handlers[i](event)\n> ~~~"
  assert.equal(answerLabels(code + "\n[Read](guide.md)", false, false), code + "\nRead")
})

test("quote markers cannot conceal a reference split across lines", () => {
  const text = "> > ~~~md\n>> [guide]\n> > : private.md\n>> ~~~"
  assert.equal(progressText(text), undefined)
  assert.deepEqual(archived(text), [])
})

test("Unicode spaces and excessive indentation cannot start or finish a quoted fence", () => {
  const root = resolve("example")
  for (const line of ["\u00a0> ~~~", "> \u00a0~~~", "    > ~~~", ">     ~~~", ">```x`"]) {
    assert.deepEqual(registered(line + "\n> [read](guide.md)"), [join(root, "guide.md")], line)
  }
  const text = [
    "   >    ~~~",
    "> ~~~\u00a0",
    ">     ~~~",
    "> [example](hidden.md)",
    ">    ~~~\t",
    "[read](guide.md)"
  ].join("\n")
  assert.deepEqual(registered(text), [join(root, "guide.md")])
})

test("a table following an unfinished quoted fence projects only visible cells", () => {
  const code = "> ~~~js\n> callbacks[i](event)\n> a | b\n> - | -"
  const table = "File | Status\n- | -\n[Guide](guide.md) | Ready | [Extra](extra.md)"
  const text = code + "\n" + table
  const shown = code + "\n| File | Status |\n- | -\n| Guide | Ready |"
  assert.equal(progressText(text), shown)
  assert.deepEqual(archived(text), [shown])
  assert.deepEqual(registered(text), [join(resolve("example"), "guide.md")])
})

test("an unfinished destination stays unavailable for quotes up to the prose boundary", () => {
  const text = ">> ~~~md\n>> **raw** [doc](private/path\n> Read [next](other.md)"
  const line = { message, text }
  assert.throws(() => selectedQuote(line, "private/path"), /Quote text changed/u)
  assert.match(selectedQuote(line, "**raw**"), /\*\*raw\*\*/u)
  assert.match(selectedQuote(line, "Read next"), /Read next/u)
})

test("quote and list margins protect literal links and end before ordinary prose", () => {
  for (const [opener, row] of [
    ["1. > ", "   > "],
    ["> - ", ">   "],
    ["> 2) > ", ">    > "]
  ]) {
    const text = [
      opener + "~~~md",
      row + "[example](example.md)",
      row + "  next line",
      row + "~~~",
      "[End](end.md)"
    ].join("\n")
    assert.deepEqual(registered(text), [resolve("example", "end.md")])
    const literal = "[example](example.md)\n  next line"
    assert.throws(() => selectedQuote({ message, text }, literal), /Quote text changed/u)
    const example = "handlers[i](event)"
    const line = { message, text: text.replace("[example](example.md)", example) }
    const code = example + "\n  next line"
    assert.equal(
      selectedQuote(line, code),
      '<codevisor-quote role="assistant" message="' +
        message.toUpperCase() +
        '">' +
        code +
        "</codevisor-quote>"
    )
  }
})
