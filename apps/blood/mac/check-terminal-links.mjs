import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { terminalFrameworks } from "./app-source.mjs"
import { compile } from "./build-reader.mjs"
import { ghosttyKit } from "./ghostty.mjs"

const { dir } = ghosttyKit(resolve(import.meta.dirname, "../../.."))
const scratch = mkdtempSync(join(tmpdir(), "blood-terminal-test-"))

try {
  const test = join(scratch, "TerminalLinkTests")
  const sources = ["ghostty", "keyboard", "surface", "drop", "host"].map(
    (file) => "kit/terminal_" + file + ".m"
  )
  compile([...sources, "TerminalLinkTests.m", "TerminalDropTests.m"], test, [
    "-I",
    dir,
    "-Wall",
    "-Wextra",
    "-Werror",
    "-framework",
    "QuartzCore",
    ...terminalFrameworks.flatMap((name) => ["-framework", name]),
    join(dir, "libcodevisor_ghostty.a")
  ])
  execFileSync(test, [], { stdio: "inherit", timeout: 30000 })
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
