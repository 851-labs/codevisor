import assert from "node:assert/strict"
import fs from "node:fs"
import { test } from "node:test"

import { syntaxThemes } from "../syntax/theme.mjs"

test("bundled GitHub themes resolve native captures to exact light and dark styles", () => {
  const lookup = syntaxThemes()
  const examples = [
    ["swift", "comment.documentation", 0x016a737d, 0x016a737d],
    ["swift", "keyword.function", 0x01d73a49, 0x01f97583],
    ["swift", "function.method", 0x016f42c1, 0x01b392f0],
    ["swift", "constructor", 0x016f42c1, 0x01b392f0],
    ["swift", "number", 0x01005cc5, 0x0179b8ff],
    ["swift", "variable.parameter", 0x01e36209, 0x01ffab70],
    ["swift", "variable.builtin", 0x01005cc5, 0x0179b8ff],
    ["swift", "punctuation.bracket", 0, 0],
    ["json", "string.special.key", 0x0124292e, 0x01e1e4e8],
    ["json", "escape", 0x01005cc5, 0x0179b8ff],
    ["javascript", "string.regex", 0x01032f62, 0x01dbedff],
    ["typescript", "type.builtin", 0x01d73a49, 0x01f97583],
    ["html", "tag", 0x0122863a, 0x0185e89d],
    ["html", "attribute", 0x01005cc5, 0x0179b8ff],
    ["markdown", "text.title", 0x03005cc5, 0x0379b8ff],
    ["markdown_inline", "text.literal", 0x01032f62, 0x019ecbff],
    ["markdown_inline", "text.uri", 0x01032f62, 0x01dbedff],
    ["markdown_inline", "text.strong", 0x0324292e, 0x03e1e4e8],
    ["markdown_inline", "text.emphasis", 0x0524292e, 0x05e1e4e8],
    ["diff", "diff.plus", 0x0122863a, 0x0185e89d],
    ["diff", "diff.minus", 0x01b31d28, 0x01fdaeb7],
    ["diff", "diff.delta", 0x01e36209, 0x01ffab70],
    ["diff", "meta.diff.range", 0x03005cc5, 0x0379b8ff]
  ]
  for (const [language, capture, light, dark] of examples) {
    assert.deepEqual(lookup(language, capture), [light, dark], `${language} ${capture}`)
  }
})

test("root selectors distinguish language variants and give inline Markdown its host scope", (t) => {
  const lookup = syntheticThemes(
    t,
    {
      tokenColors: [
        {
          scope: [" L: source.shell\tkeyword, source.js keyword", "R: source.ts keyword "],
          settings: { foreground: "#112233" }
        },
        { scope: "source.js.jsx keyword", settings: { foreground: "#abcdef" } },
        { scope: "text.html.basic keyword", settings: { fontStyle: "bold" } },
        { scope: "text.html.markdown keyword", settings: { fontStyle: "italic" } }
      ]
    },
    {
      settings: [
        { scope: "source keyword - source.js - source.tsx", settings: { fontStyle: "bold" } }
      ]
    }
  )

  assert.deepEqual(lookup("bash", "keyword"), [0x01112233, 0x02000000])
  assert.deepEqual(lookup("javascript", "keyword"), [0x01112233, 0])
  assert.deepEqual(lookup("jsx", "keyword"), [0x01abcdef, 0])
  assert.deepEqual(lookup("typescript", "keyword"), [0x01112233, 0x02000000])
  assert.deepEqual(lookup("tsx", "keyword"), [0, 0])
  assert.deepEqual(lookup("html", "keyword"), [0x02000000, 0])
  assert.deepEqual(lookup("markdown", "keyword"), [0x04000000, 0])
  assert.deepEqual(lookup("markdown_inline", "keyword"), [0x04000000, 0])
})

test("Swift's language-specific function color and the strongest font win independently", (t) => {
  const lookup = syntheticThemes(
    t,
    {
      tokenColors: [
        { scope: "source.swift storage.type.function", settings: { foreground: "#abcdef" } },
        { scope: "keyword.control", settings: { fontStyle: "bold  italic underline" } },
        { scope: "keyword", settings: { foreground: "#111111", fontStyle: "italic" } },
        { scope: "source.swift", settings: { foreground: "#eeeeee", fontStyle: "bold" } }
      ]
    },
    {
      tokenColors: [
        { scope: "source.swift keyword", settings: { fontStyle: "" } },
        { scope: "storage.type.function", settings: { foreground: "#000000", fontStyle: "bold" } },
        { scope: "source.swift", settings: { foreground: "#ffffff", fontStyle: "italic" } }
      ]
    }
  )

  assert.deepEqual(lookup("swift", "keyword.function"), [0x07abcdef, 0x01000000])
  assert.deepEqual(lookup("python", "keyword.function"), [0x07111111, 0x03000000])
  assert.deepEqual(lookup("swift", "keyword.type"), [0x05111111, 0x01ffffff])
  assert.deepEqual(lookup("swift", "none"), [0x03eeeeee, 0x05ffffff])
})

test("one component is worth 100 Swift characters and later rules break ties across leaves", (t) => {
  const shorter = "function.declaration" + "x".repeat(99)
  const tied = shorter + "👩‍💻"
  const longer = tied + "x"
  const direct = {
    scope: [shorter, tied, longer],
    settings: { foreground: "#aBc", fontStyle: "bold" }
  }
  const mapped = {
    scope: "entity.name.function",
    settings: { foreground: "#12345678", fontStyle: "italic" }
  }
  const lookup = syntheticThemes(
    t,
    { tokenColors: [direct, mapped] },
    { tokenColors: [mapped, direct] }
  )

  assert.deepEqual(lookup("swift", shorter), [0x05123456, 0x05123456])
  assert.deepEqual(lookup("swift", tied), [0x05123456, 0x03aabbcc])
  assert.deepEqual(lookup("swift", longer), [0x03aabbcc, 0x03aabbcc])
})

test("wildcards and exclusions respect both positions in the ordered root and leaf stack", (t) => {
  const lookup = syntheticThemes(t, {
    tokenColors: [
      { scope: "source * - comment string", settings: { foreground: "#dd5500" } },
      { scope: "* - source.swift", settings: { fontStyle: "italic" } },
      { scope: "* source.swift, keyword source.swift", settings: { foreground: "#ffffff" } },
      { scope: "source.swift * *", settings: { fontStyle: "bold" } }
    ]
  })

  assert.deepEqual(lookup("swift", "keyword"), [0x01dd5500, 0])
  assert.deepEqual(lookup("swift", "comment.documentation"), [0, 0])
  assert.deepEqual(lookup("rust", "string"), [0x04000000, 0])
  assert.deepEqual(lookup("rust", "number"), [0x05dd5500, 0])
})

test("dotted fallback keeps unmapped leaves and stops at the first non-identity mapping", (t) => {
  const lookup = syntheticThemes(t, {
    tokenColors: [
      { scope: "function.method", settings: { fontStyle: "italic" } },
      { scope: "entity.name.function", settings: { foreground: "#040302" } },
      { scope: "support.function.builtin", settings: { foreground: "#112233" } },
      { scope: "string.quoted", settings: { fontStyle: "bold" } },
      { scope: "string.interpolated", settings: { foreground: "#445566" } },
      { scope: "variable.other.property", settings: { foreground: "#50fa7b" } },
      { scope: "markup - markup.bold", settings: { foreground: "#778899" } }
    ]
  })

  assert.deepEqual(lookup("swift", "function.method.builtin"), [0x05040302, 0])
  assert.deepEqual(lookup("python", "function.builtin"), [0x01112233, 0])
  assert.deepEqual(lookup("diff", "string.special.path"), [0x01445566, 0])
  assert.deepEqual(lookup("json", "string.special.key"), [0x0150fa7b, 0])
  assert.deepEqual(lookup("swift", "variable.member"), [0x0150fa7b, 0])
  assert.deepEqual(lookup("markdown_inline", "markup.strong"), [0x01778899, 0])
})

test("empty tokenColors suppress legacy settings and only scoped syntax styles contribute", (t) => {
  const lookup = syntheticThemes(
    t,
    {
      tokenColors: [],
      settings: [{ scope: "*", settings: { foreground: "#ffffff" } }]
    },
    {
      settings: [
        { settings: { foreground: "#333333" } },
        { scope: ["", " , L: , R: "], settings: { fontStyle: "bold" } },
        { scope: "keyword" },
        { scope: "keyword", settings: { background: "#888888" } },
        { scope: "keyword", settings: { fontStyle: "bold\titalic underline" } },
        { scope: "constant.numeric", settings: { fontStyle: "italic" } }
      ]
    }
  )

  assert.deepEqual(lookup("swift", "keyword"), [0, 0])
  assert.deepEqual(lookup("swift", "number"), [0, 0x04000000])
  assert.deepEqual(lookup("swift", "unmatched"), [0, 0])
})

function syntheticThemes(t, light, dark = {}) {
  const original = fs.readFileSync
  const read = t.mock.method(fs, "readFileSync", (path, ...args) => {
    if (String(path).endsWith("github-light.json")) return JSON.stringify(light)
    if (String(path).endsWith("github-dark.json")) return JSON.stringify(dark)
    return original(path, ...args)
  })

  try {
    return syntaxThemes()
  } finally {
    read.mock.restore()
  }
}
