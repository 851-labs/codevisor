import { execFileSync } from "node:child_process"
import { join } from "node:path"

import { compile } from "./build-reader.mjs"

export function testHost(scratch) {
  const fixture = join(scratch, "WorkerFixture")
  execFileSync("/usr/bin/xcrun", [
    "clang",
    "-Wall",
    "-Wextra",
    "-Werror",
    join(import.meta.dirname, "WorkerFixture.c"),
    "-o",
    fixture
  ])
  for (const name of ["Connect", "Trust", "Worker", "Handshake"]) {
    const path = join(scratch, name + "Tests")
    const files = [name + ".m", name + "Tests.m"]
    if (name === "Handshake") files.push("Worker.m")
    compile(files, path, ["-framework", "Security", "-Wall", "-Wextra", "-Werror"])
    execFileSync(path, name === "Worker" ? [fixture] : [], { stdio: "inherit", timeout: 30000 })
  }
}
