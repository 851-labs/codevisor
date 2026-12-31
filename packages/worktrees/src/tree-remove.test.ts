import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "vitest"

import { testTempDir } from "./git-test-support.js"
import { removeTree } from "./tree-remove.js"

it("removes read-only folders without touching what they link to", async () => {
  const folder = testTempDir(join(tmpdir(), "codevisor-remove-"))
  const doomed = join(folder, "doomed")
  const kept = join(folder, "kept")
  mkdirSync(join(doomed, "locked/nested"), { recursive: true })
  mkdirSync(kept)
  writeFileSync(join(kept, "file"), "keep me")
  writeFileSync(join(doomed, "locked/nested/file"), "x")
  symlinkSync(kept, join(doomed, "locked/link"))
  chmodSync(join(doomed, "locked/nested"), 0o555)
  chmodSync(join(doomed, "locked"), 0o555)

  await removeTree(doomed)

  expect(existsSync(doomed)).toBe(false)
  expect(existsSync(join(kept, "file"))).toBe(true)
})
