import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

test("the caption bridge rejects invalid rectangles and passes logical points to the window host", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "blood-caption-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const binary = join(cwd, process.platform === "win32" ? "caption.exe" : "caption")
  const root = join(import.meta.dirname, "..")
  const args = [join(root, "win_titlebar.c"), join(root, "test", "titlebar_bridge.c"), "-o", binary]
  if (process.platform === "win32") args.push("-luser32")
  execFileSync("clang", ["-std=c17", "-Werror", "-Wall", "-Wextra", ...args], { cwd })
  execFileSync(binary, [], { cwd })
})
