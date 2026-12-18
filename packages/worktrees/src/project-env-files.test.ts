import { existsSync } from "node:fs"
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it, onTestFinished } from "vitest"

import { isSafeRelativePath, writeEnvFiles } from "./project-env-files.js"

it.each(["C:\\.env", "C:.env", "\\\\host\\share\\.env", "a\\..\\..\\.env", "../.env"])(
  "rejects non-portable project paths like %s",
  (path) => expect(isSafeRelativePath(path)).toBe(false)
)

it("uses Git paths and validates the destination before creating any directories", async () => {
  const directory = await mkdtemp(join(tmpdir(), "env-project-"))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const root = join(directory, "repo")
  await mkdir(root)
  await writeEnvFiles(root, [{ path: "app/.env", contents: "OK=1" }])
  expect(await readFile(join(root, "app", ".env"), "utf8")).toBe("OK=1")
  await expect(writeEnvFiles(root, [{ path: "../escape/.env", contents: "" }])).rejects.toThrow(
    "escapes"
  )
  expect(existsSync(join(directory, "escape"))).toBe(false)
})
