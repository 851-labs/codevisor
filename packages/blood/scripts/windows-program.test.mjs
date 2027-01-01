import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { openWithoutConsole } from "./windows-program.mjs"

const HEADER = 0x80
const SUBSYSTEM = HEADER + 0x5c

test("only the word for the console changes, and only in a program", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "windows-program-"))
  t.after(() => rmSync(folder, { recursive: true }))
  const program = join(folder, "program.exe")
  const bytes = Buffer.alloc(0x200, 7)
  bytes.writeUInt32LE(HEADER, 0x3c)
  bytes.writeUInt16LE(3, SUBSYSTEM)
  writeFileSync(program, bytes)

  openWithoutConsole(program)
  bytes.writeUInt16LE(2, SUBSYSTEM)
  assert.deepEqual(readFileSync(program), bytes)
  openWithoutConsole(program)
  assert.deepEqual(readFileSync(program), bytes)

  bytes.writeUInt16LE(9, SUBSYSTEM)
  writeFileSync(program, bytes)
  assert.throws(() => openWithoutConsole(program), /no program of Windows/)
})
