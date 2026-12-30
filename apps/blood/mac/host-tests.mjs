import { execFileSync } from "node:child_process"
import { join } from "node:path"

import { compile } from "./build-reader.mjs"

export function testHost(scratch) {
  const login = join(scratch, "LoginItemTests")
  compile(["LoginItem.m", "LoginItemTests.m"], login, [
    "-framework",
    "ServiceManagement",
    "-Wall",
    "-Wextra",
    "-Werror"
  ])
  execFileSync(login, [], { stdio: "inherit", timeout: 30000 })
  const sounds = join(scratch, "SoundsTests")
  compile(["../notification_sounds.m", "SoundsTests.m"], sounds, [
    "-framework",
    "AVFoundation",
    "-Wall",
    "-Wextra",
    "-Werror"
  ])
  execFileSync(sounds, [], { stdio: "inherit", timeout: 30000 })
  const video = join(scratch, "VideoTests")
  compile(["VideoTests.m"], video, [
    "-framework",
    "AVFoundation",
    "-framework",
    "AVKit",
    "-Wall",
    "-Wextra",
    "-Werror"
  ])
  execFileSync(video, [], { stdio: "inherit", timeout: 30000 })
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
  for (const name of ["Connect", "Trust", "Worker", "Handshake", "Browser"]) {
    const path = join(scratch, name + "Tests")
    const files = [name === "Browser" ? "../browser_pane.m" : name + ".m", name + "Tests.m"]
    if (name === "Handshake") files.push("Worker.m")
    compile(files, path, [
      "-framework",
      name === "Browser" ? "WebKit" : "Security",
      "-Wall",
      "-Wextra",
      "-Werror"
    ])
    execFileSync(path, name === "Worker" ? [fixture] : [], { stdio: "inherit", timeout: 30000 })
  }
}
