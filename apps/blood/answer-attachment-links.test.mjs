import assert from "node:assert/strict"
import { test } from "node:test"

import { answerAttachmentText } from "./answer-attachment-links.mjs"
import { parseTable } from "./markdown-table.mjs"
import { attachments } from "./prompt-fixture.mjs"

const [image, notes] = attachments
const origin = "https://attachments.codevisor.invalid/"
const photo = origin + image.fileId
const file = origin + notes.fileId
const embedded = `![Diagram](${photo})`
const download = `[Read **notes**](${file}?name=notes.txt)`

test("uses authored labels and leaves thumbnail and filename display to the caller", () => {
  const text = `## Result\n\n${embedded}\n\n- ${download} or [open image](${photo}).`
  assert.equal(
    answerAttachmentText(text, attachments),
    "## Result\n\n\n\n- Read **notes** or open image."
  )
  assert.equal(answerAttachmentText(embedded, attachments), "")
  assert.equal(answerAttachmentText(`![Document](${file})`, attachments), "Document")
  assert.equal(answerAttachmentText(`[Download](${file})`, attachments), "Download")
})

test("generated image IDs work with empty alt text, angle targets and titles", () => {
  const generated = { ...image, fileId: "generated-" + "abcdef01".repeat(8) }
  const target = origin + generated.fileId
  const text = `![]( <${target}> "snapshot" )![again](${target}?name=a.png 'title')`
  assert.equal(answerAttachmentText(text, [generated]), "")
})

test("query names cannot rename a file or supply a label", () => {
  const query = "?name=secret%20(1).md&name=other.png"
  const text = `[📄 *Report*](${file}${query}) [Copy]( <${file}?name=../fake> "private" )`
  assert.equal(answerAttachmentText(text, attachments), "📄 *Report* Copy")
  assert.equal(answerAttachmentText(`[](${file}${query})`, attachments), "Link")
  assert.equal(answerAttachmentText(`[${file}](${file})`, attachments), "Link")
})

test("repeated links remove each embed and retain each distinct prose reference", () => {
  const text = `${embedded}${embedded}See ${download}, then [compare](${file}).${embedded}`
  assert.equal(answerAttachmentText(text, attachments), "See Read **notes**, then compare.")
})

test("only the exact bound ID at the literal server origin matches", () => {
  const targets = [
    origin + notes.fileId,
    origin + image.fileId.toUpperCase(),
    origin + "other?name=" + image.fileId,
    origin + "%34" + image.fileId.slice(1),
    origin + "./" + image.fileId,
    photo + "0",
    photo + "/extra",
    photo + "%2Fextra",
    photo + "#fragment",
    photo + "?name=x#fragment",
    photo.replace("https:", "http:"),
    photo.replace(".invalid/", ".invalid.evil/"),
    photo.replace(".invalid/", ".invalid@evil.test/"),
    photo.replace(".invalid/", ".invalid:443/"),
    "https://example.test/?next=" + photo,
    "sandbox:/mnt/data/diagram.png",
    "file:///tmp/diagram.png"
  ]
  const raw = targets.map((target) => `![x](${target}) [open](${target})`).join("\n")
  assert.equal(answerAttachmentText(raw + "\n" + embedded, [image]), raw + "\n")
  for (const files of [undefined, [], [notes]]) {
    assert.equal(answerAttachmentText(embedded, files), embedded)
  }
})

test("keeps unrelated web links, local links and literal prose byte for byte", () => {
  const before = "  **See** [site](https://example.test/a) ![logo](https://example.test/b)\r\n"
  const after = "\n[Source](src/file.swift#L1)\r\n| Name | State |\n| - | - |\n| a | b |\n"
  const text = before + download + after
  assert.equal(answerAttachmentText(text, attachments), before + "Read **notes**" + after)
  const plain = `${photo} [incomplete](${file}\n[ref]: ${photo}`
  assert.equal(answerAttachmentText(plain, attachments), plain)
})

test("odd escapes protect both openers while paired backslashes stay visible", () => {
  const literal = `\\${embedded} \\${download} \\\\!`
  assert.equal(answerAttachmentText(literal, attachments), literal)
  assert.equal(
    answerAttachmentText("\\\\" + embedded + "\\\\" + download, attachments),
    "\\\\\\\\Read **notes**"
  )
  assert.equal(answerAttachmentText(`[part \\] 2](${file})`, attachments), "part \\] 2")
})

test("matching backticks protect inline and multiline code, including unmatched inner runs", () => {
  const code = "`" + embedded + "` or ``sample `\n" + download + "``"
  assert.equal(answerAttachmentText(code + " " + download, attachments), code + " Read **notes**")
  assert.equal(
    answerAttachmentText("`unclosed " + download, attachments),
    "`unclosed Read **notes**"
  )
  assert.equal(answerAttachmentText("[`a[b]`](" + file + ")", attachments), "`a[b]`")
})

test("keeps ordinary code, indents and fenced examples, including quoted and open fences", () => {
  const blocks = [
    "```js\nconst file = handlers[i](event)\n" + download + "\n> ```\n" + embedded + "\n```",
    "~~~~md\n~~~\n" + embedded + "\n~~~~",
    "> > ```\n>> " + download + "\n>> ```",
    "    " + embedded + "\n\t" + download + "\n>     " + embedded
  ].join("\r\n")
  const tail = "\n~~~md\n" + download
  assert.equal(
    answerAttachmentText(blocks + "\n" + download + tail, attachments),
    blocks + "\nRead **notes**" + tail
  )
})

test("empty unframed edge cells never move adjacent labels, code or results", () => {
  const text = [
    embedded + "|Result|Link",
    ":-|-:|-",
    embedded + "|FAIL|" + download,
    "a|" + embedded + "|b",
    "c|d|" + embedded,
    "`" + embedded + "`|[Read \\| write](" + file + ")|[Site](https://example.test)",
    "",
    "After"
  ].join("\r\n")
  const output = answerAttachmentText(text, attachments)
  assert.deepEqual(parseTable(output.split("\r\n"), 0), {
    columns: 3,
    next: 6,
    cells: [
      "",
      "Result",
      "Link",
      "",
      "FAIL",
      "Read **notes**",
      "a",
      "",
      "b",
      "c",
      "d",
      "",
      "`" + embedded + "`",
      "Read | write",
      "[Site](https://example.test)"
    ]
  })
  assert.ok(output.endsWith("\r\n\r\nAfter"))
})

test("keeps unchanged rows and never joins a link across cells", () => {
  const table = "A|B\n-|-\n[broken|label](" + file + ")\n  old | row  \n"
  const row = "|" + embedded + "|" + download + "|"
  assert.equal(answerAttachmentText(table + row, attachments), table + "||Read **notes**|")
})

test("long malformed prefixes and unmatched runs do not hide a later valid link", () => {
  const prefix = "[".repeat(100_000) + " >".repeat(10_000) + "\n" + "[x](<".repeat(10_000)
  const runs = Array.from({ length: 150 }, (_, i) => "`".repeat(i + 1)).join(" ")
  const text = prefix + " " + runs + " "
  assert.equal(answerAttachmentText(text + download, attachments), text + "Read **notes**")
})

test("removing embeds cannot turn adjacent prose into a live file link", () => {
  const text = "[Guide]" + embedded + embedded + "(private.md) [Real](public.md)"
  assert.equal(answerAttachmentText(text, attachments), "[Guide] (private.md) [Real](public.md)")
})

test("a multiline code sample cannot join distant brackets or displace later lines", () => {
  const sample = "![a `literal\r\nexample`](" + photo + ")"
  const text = sample + "\n" + download + "\r\nLast"
  assert.equal(answerAttachmentText(text, attachments), sample + "\nRead **notes**\r\nLast")
})

test("a closed triple backtick span at line start does not swallow the next link", () => {
  const sample = "```" + embedded + "```"
  const text = sample + " " + download + "\n" + embedded
  assert.equal(answerAttachmentText(text, attachments), sample + " Read **notes**\n")
})

test("framing a newly empty cell preserves pipe syntax in adjacent inline code", () => {
  const header = "File|Example\n---|---\n"
  const output = answerAttachmentText(header + embedded + "|`a|b`", attachments)
  assert.ok(output.includes("`a|b`"))
  assert.deepEqual(parseTable(output.split("\n"), 0)?.cells, ["File", "Example", "", "`a|b`"])
})
