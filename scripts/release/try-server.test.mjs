import assert from "node:assert/strict"
import { test } from "node:test"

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
