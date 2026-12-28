import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { queries, syntaxAssets } from "../syntax/assets.mjs"
import { grammarFiles, languages, vendor } from "../syntax/grammars.mjs"

test("the Swift grammar uses the full token bitset on 32-bit unsigned long platforms", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "desktop-syntax-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const files = grammarFiles(directory)
  assert.equal(files.length, new Set(files).size)
  assert.ok(!files.includes(join(vendor, "swift/src/scanner.c")))
  const path = join(directory, "swift-scanner.c")
  assert.ok(files.includes(path))
  const source = readFileSync(path, "utf8")
  assert.match(source, /UINT64_C\(1\) << FAKE_TRY_BANG/)
  assert.match(source, /UINT64_C\(1\) << suppressor/)
  assert.deepEqual(
    readFileSync(join(directory, "swift-parser.h")),
    readFileSync(join(vendor, "swift/src/tree_sitter/parser.h"))
  )
})

function query(name) {
  return readFileSync(join(vendor, "../Resources/Queries", name + ".scm"), "utf8")
}

test("query inheritance retains the complete language and component fragments", () => {
  for (const name of languages) assert.ok(queries(name).highlights.trim().length)
  for (const name of ["typescript", "tsx"]) {
    const { highlights } = queries(name)
    assert.ok(highlights.startsWith(query("javascript/highlights")))
    assert.ok(highlights.includes(query("typescript/highlights")))
    assert.equal(highlights.includes(query("javascript/highlights-jsx")), name === "tsx")
  }
  assert.throws(() => queries("unknown"), /Unknown syntax grammar/)
  const assets = syntaxAssets()
  assert.match(assets, /tree_sitter_swift/)
  assert.ok(assets.includes("١") && assets.includes("１"))
})
