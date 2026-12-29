import assert from "node:assert/strict"
import { test } from "node:test"

import { parseTable } from "./markdown-table.mjs"

test("keeps raw inline markup and Unicode in reading order from the supplied header", () => {
  const lines = [
    "Intro",
    "   | **名前** | Guide | State | Cost  ",
    "- | :- | :--: | ---: |",
    "| e\u0301\t| [開く](docs/目次.md) | 👩🏽‍💻 | \u00a042\u00a0 |\t",
    "After"
  ]
  assert.deepEqual(parseTable(lines, 1), {
    cells: [
      "**名前**",
      "Guide",
      "State",
      "Cost",
      "e\u0301",
      "[開く](docs/目次.md)",
      "👩🏽‍💻",
      "\u00a042\u00a0"
    ],
    columns: 4,
    next: 4
  })
})

test("edge pipes frame rows while empty, short and long rows keep the header width", () => {
  const lines = ["A||C|", "|:-|:-:|-:|", "|| middle ||", "short |", "|1|2|3|ignored|"]
  assert.deepEqual(parseTable(lines, 0), {
    cells: ["A", "", "C", "", "middle", "", "short", "", "", "1", "2", "3"],
    columns: 3,
    next: 5
  })
})

test("a single column still requires a dividing pipe on every consumed line", () => {
  for (const end of ["", "  ", "|", "prose", "a \\| b", "`a|b`", "a|\u0301b"]) {
    const lines = ["|Notes", ":--:|", "||", "tail\\||", end, "|later|"]
    assert.deepEqual(parseTable(lines, 0), { cells: ["Notes", "", "tail|"], columns: 1, next: 4 })
    assert.equal(parseTable([end, "|---|"], 0), undefined)
  }
  assert.equal(parseTable(["|Notes|", "---"], 0), undefined)
})

test("only the backslash escaping a pipe disappears, including inside code", () => {
  const lines = [
    "Key \\| alias | Value",
    "-|-",
    "a\\|b\\|c | tail\\|",
    "even\\\\| \\*raw\\*",
    "odd\\\\\\|x | `a\\\\|b`",
    "`c\\|d` | end\\"
  ]
  assert.deepEqual(parseTable(lines, 0), {
    cells: [
      "Key | alias",
      "Value",
      "a|b|c",
      "tail|",
      "even\\\\",
      "\\*raw\\*",
      "odd\\\\|x",
      "`a\\\\|b`",
      "`c|d`",
      "end\\"
    ],
    columns: 2,
    next: 6
  })
})

test("only whole graphemes and matched runs of the same width act as syntax", () => {
  const lines = [
    "`a|b` | Meaning",
    "-|-",
    "``a ` | b`` | nested",
    "``open | short`",
    "\\``lit | tick`",
    "`left|right`\u0301",
    "x|\u0301y | decorated",
    "| ```a|b``` | code |"
  ]
  assert.deepEqual(parseTable(lines, 0), {
    cells: [
      "`a|b`",
      "Meaning",
      "``a ` | b``",
      "nested",
      "``open",
      "short`",
      "\\``lit",
      "tick`",
      "`left",
      "right`\u0301",
      "x|\u0301y",
      "decorated",
      "```a|b```",
      "code"
    ],
    columns: 2,
    next: lines.length
  })
})

test("an unmatched run leaves later code spans intact beyond the inline rendering limit", () => {
  const code = "`open ``" + "x|".repeat(8_192) + "``"
  assert.deepEqual(parseTable([code + "|end", "-|-"], 0), {
    cells: [code, "end"],
    columns: 2,
    next: 2
  })
})

test("incomplete pairs, invalid delimiters and mismatched widths fall back to prose", () => {
  for (const header of [-1, 1, 2, Number.MAX_SAFE_INTEGER]) {
    assert.equal(parseTable(["A|B", "-|-"], header), undefined)
  }
  for (const separator of [
    "",
    "|---|",
    "-|-|-",
    "-||",
    "-|:",
    "::-|-",
    "-|-::",
    "-- --|-",
    "-|- extra",
    "-\\|-",
    "    -|-",
    " \t-|-",
    "-|-\r",
    "-|\u00a0-"
  ]) {
    assert.equal(parseTable(["A|B", separator], 0), undefined, separator)
  }
})

test("another Markdown block cannot open or continue a table", () => {
  for (const block of [
    "- item|b",
    "  + item|b",
    "*\titem|b",
    "1. item|b",
    "123456789)\titem|b",
    "```js|b",
    "   ~~~~text|b",
    "######\theading|b",
    ">quote|b",
    "    code|b",
    "  \tcode|b",
    "a\r|b"
  ]) {
    assert.equal(parseTable([block, "-|-"], 0), undefined, block)
    const table = parseTable(["A|B", "-|-", block, "later|row"], 0)
    assert.deepEqual(table, { cells: ["A", "B"], columns: 2, next: 2 }, block)
  }
})

test("lookalike markers outside the heading and list rules remain data", () => {
  const lines = ["#tag|x", " -\t| - ", "####### title|y", "1234567890. item|z"]
  assert.deepEqual(parseTable(lines, 0), {
    cells: ["#tag", "x", "####### title", "y", "1234567890. item", "z"],
    columns: 2,
    next: 4
  })
})

test("an adjacent header is recognized at its own width before truncation", () => {
  const lines = ["A|B", "-|-", "x|y", "Day|AM|PM", ":--|--:|--:", "Mon|3|5"]
  const first = parseTable(lines, 0)
  assert.deepEqual(first, { cells: ["A", "B", "x", "y"], columns: 2, next: 3 })
  assert.deepEqual(parseTable(lines, first.next), {
    cells: ["Day", "AM", "PM", "Mon", "3", "5"],
    columns: 3,
    next: 6
  })
})

test("the column limit applies even to discarded fields", () => {
  const wide = "x|".repeat(33)
  assert.equal(parseTable([wide, "-|".repeat(33)], 0), undefined)
  assert.equal(parseTable(["A|B", "-|-", wide], 0), undefined)
})

test("the 2048-cell budget includes headers and padding but excludes an adjacent table", () => {
  const full = ["H|".repeat(32), "-|".repeat(32), ...Array(63).fill("|one|")]
  const table = parseTable([...full, "Next|", "-|"], 0)
  assert.equal(table.columns, 32)
  assert.equal(table.next, 65)
  assert.equal(table.cells.length, 2_048)
  assert.equal(table.cells[2_016], "one")
  assert.equal(table.cells[2_047], "")
  assert.equal(parseTable([...full, "|overflow|"], 0), undefined)
})

test("the byte budget includes newlines, discarded cells and untrimmed UTF-8", () => {
  const prefix = "A|B\n-|-\n雪|🌿|"
  const exact = prefix + "x".repeat(65_536 - Buffer.byteLength(prefix))
  assert.deepEqual(parseTable(exact.split("\n"), 0), {
    cells: ["A", "B", "雪", "🌿"],
    columns: 2,
    next: 3
  })
  assert.equal(parseTable((exact + " ").split("\n"), 0), undefined)
  assert.equal(parseTable(["雪".repeat(21_845) + "|", "-|"], 0), undefined)
})
