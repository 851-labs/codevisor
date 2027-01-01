import assert from "node:assert/strict"
import test from "node:test"

import { functionNames, namesFile, readable } from "./windows-names.mjs"

const map = `
 Address         Publics by Value              Rva+Base               Lib:Object
 0001:00002850       blood$client_client.window.State.on$d7894836b3fec1c0 0000000140003850     a.o
 0001:00002900       memcpy                     0000000140003900     b.o
 0001:00002a00       strlen                     0000000140003a00     b.o
 0001:00007910       main                       0000000140008910     a.o
 0002:000027f8       __imp__set_app_type        00000001400137f8     ucrt.dll
`

test("names only our functions, and ends each where the next function begins", () => {
  const names = functionNames(map, 0x140000000n)
  const text = namesFile(names, { entry: 0x10, size: 0x20000 })
  assert.equal(text, "codevisor-names 10 20000\n3850 client.window.State.on\n3900 \n8910 main\n")
})

test("leaves out the compiler's hash and every name that could belong to somebody else", () => {
  assert.equal(readable("blood$ui_ui.engine.draw$0123456789abcdef"), "ui.engine.draw")
  assert.equal(readable("blood_ui_poll"), "blood_ui_poll")
  for (const other of ["CreateFileW", "?f@@YAXXZ", "client.a/b", "secret"]) assert.equal(readable(other), "")
})
