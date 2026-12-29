import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { test } from "node:test"

import { fileLinks } from "./links.mjs"

const root = resolve("example")
const message = (text) => ({ user: false, text })

test("assistant links resolve to local tabs once, keeping the original fragment", () => {
  const found = fileLinks(
    root,
    [
      { user: true, text: "[Example](my.txt)" },
      message("[First](./docs/a%20b.md#L3) [same](./docs/a%20b.md#L3) [🍎](果実.txt)")
    ],
    (path) => ({ path })
  )
  assert.deepEqual(found, [
    { href: "./docs/a%20b.md#L3", tab: { path: join(root, "docs", "a b.md") }, line: 3 },
    { href: "果実.txt", tab: { path: join(root, "果実.txt") }, line: 0 }
  ])
})
test("a conversation cannot supply a network URL or escape the checkout", () => {
  const unsafe = [
    "https://example.org/file.txt",
    "/tmp/x",
    "//server/x",
    "file:///secret",
    "..",
    "./.env",
    "%2egit/config",
    "..%5cfoo",
    "a/%2E%2e/b",
    "%252e%252e%252fx",
    "x%00.txt",
    "a%0a.txt",
    "a%ED%A0%80",
    "a%2Fb",
    "C:\\foo",
    "a//b",
    "x?foo",
    "d#L0",
    "d#L-2",
    "d#L1/../a"
  ]
  const selected = fileLinks(
    root,
    [message(unsafe.map((url) => "[bad](" + url + ")").join(" "))],
    () => assert.fail("unexpected target")
  )
  assert.deepEqual(selected, [])
  assert.deepEqual(
    fileLinks(undefined, [message("[x](x.txt)")], () => assert.fail("no checkout")),
    []
  )
})
test("cap available document targets independently of the rest of the chat", () => {
  const body = Array.from({ length: 256 }, (_, n) => "[file](" + n + ".txt)").join(" ")
  assert.equal(fileLinks(root, [message(body)], (path) => ({ path })).length, 64)
})

test("file links never register subscript calls or example paths in code", () => {
  const source = [
    "`handlers[i](first)`",
    "- ~~~",
    "  handlers[j](SECOND)",
    "  [demo](example.txt)",
    "  ~~~",
    "Open [actual](real.txt)"
  ].join("\n")
  const calls = []
  const result = fileLinks(root, [message(source)], (path) => {
    calls.push(path)
    return { path }
  })
  assert.deepEqual(calls, [join(root, "real.txt")])
  assert.equal(result.length, 1)
})

test("code and bold labels register the same local file without treating its examples as links", () => {
  const text = [
    "Open [`Plant.md`](./docs/Plant%20guide.md#L7) or [**the index**](Index.md).",
    "`[skip](sample.txt)` [`rejected`](../other.md)",
    "```md",
    "[`ignore`](secret.txt)",
    "```"
  ].join("\n")
  const paths = fileLinks(root, [message(text)], (path) => path)
  assert.deepEqual(paths, [
    { href: "./docs/Plant%20guide.md#L7", tab: join(root, "docs", "Plant guide.md"), line: 7 },
    { href: "Index.md", tab: join(root, "Index.md"), line: 0 }
  ])
})
