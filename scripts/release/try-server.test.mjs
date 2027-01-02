import assert from "node:assert/strict"
import { test } from "node:test"

import { clearAway } from "./clear-away.mjs"
import { foreignPrograms } from "./try-server.mjs"

test("a program for another processor is found", () => {
  const listing = [
    "/a/node: Mach-O 64-bit executable x86_64",
    "/a/x86_64/net.node: Mach-O 64-bit dynamically linked shared library arm64",
    "/a/both: Mach-O universal binary with 2 architectures: [x86_64:Mach-O] [arm64]",
    "/a/both (for architecture arm64): Mach-O 64-bit executable arm64",
    "/a/main.js: JavaScript source, ASCII text"
  ].join("\n")
  assert.deepEqual(foreignPrograms(listing, "x86_64"), ["/a/x86_64/net.node"])
  assert.deepEqual(foreignPrograms(listing, "arm64"), ["/a/node"])
})

const busy = () => {
  throw new Error("ENOTEMPTY, Directory not empty")
}

test("a folder that can't be deleted after a trial stays behind and fails nothing", () => {
  assert.doesNotThrow(() => clearAway("/nowhere/busy", busy))
  assert.doesNotThrow(() => clearAway("/nowhere/that/exists"))
})
