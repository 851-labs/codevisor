import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { hasSignature, unsignedPrograms } from "./blood-app/windows-signature.mjs"
import { packWindowsApp, windowsProgram } from "./windows-app-fixture.mjs"

const folderFor = (t) => {
  const folder = mkdtempSync(join(tmpdir(), "windows-signature-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

test("a program has a signature only when one is really in the file", () => {
  assert.equal(hasSignature(windowsProgram({ start: 900, size: 100 })), true)
  assert.equal(hasSignature(windowsProgram({ start: 0, size: 0 })), false)
  assert.equal(hasSignature(windowsProgram({ start: 900, size: 4000 })), false)
  assert.equal(hasSignature(Buffer.from("#!/bin/sh")), false)
})

test("the archive of the Windows app names what isn't signed, and what is missing", (t) => {
  assert.deepEqual(unsignedPrograms(packWindowsApp(folderFor(t), { isSigned: true })), [])
  const programs = ["bin/Codevisor.exe", "bin/codevisor-server.exe"]
  const unsigned = packWindowsApp(folderFor(t), { isSigned: false, programs })
  assert.deepEqual(unsignedPrograms(unsigned), [...programs, "libexec/codevisor-update.exe"])
  const partly = packWindowsApp(folderFor(t), { isSigned: true, programs })
  assert.deepEqual(unsignedPrograms(partly), ["libexec/codevisor-update.exe"])
})
