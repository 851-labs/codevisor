import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

test(
  "AppKit keeps sidebar selections tied to their source rows across submenus and separators",
  {
    skip: process.platform !== "darwin"
  },
  (t) => {
    const folder = mkdtempSync(join(tmpdir(), "sidebar-menu-"))
    t.after(() => rmSync(folder, { recursive: true, force: true }))
    const binary = join(folder, "sidebar-menu")
    execFileSync("cc", [
      "-fobjc-arc",
      "-framework",
      "AppKit",
      join(import.meta.dirname, "sidebar-menu.m"),
      "-o",
      binary
    ])
    execFileSync(binary)
  }
)
