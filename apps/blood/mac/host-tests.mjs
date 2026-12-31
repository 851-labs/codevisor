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
  for (const test of ["NoticeFeedback", "SoundCatalog"]) {
    const program = join(scratch, test + "Tests")
    const sources = [test + "Tests.m"]
    if (test === "SoundCatalog") sources.unshift("../sound_catalog.m")
    compile(sources, program, ["-framework", "AVFoundation", "-Wall", "-Wextra", "-Werror"])
    execFileSync(program, [], { stdio: "inherit", timeout: 30000 })
  }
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
  const session = ["address", "prompts", "upload", "download", "session"]
  for (const [name, sources] of Object.entries({
    BrowserAddress: ["address"],
    BrowserPrompts: ["prompts"],
    BrowserUpload: ["upload"],
    BrowserDownload: ["address", "download"],
    BrowserSession: session,
    BrowserPopup: session,
    Browser: [...session, "pane"]
  })) {
    const path = join(scratch, name + "Tests")
    const files = [...sources.map((item) => "../browser_" + item + ".m"), name + "Tests.m"]
    compile(files, path, ["-framework", "WebKit", "-Wall", "-Wextra", "-Werror"])
    execFileSync(path, [], { stdio: "inherit", timeout: 30000 })
  }
  for (const name of ["Connect", "Trust", "Worker", "Handshake"]) {
    const path = join(scratch, name + "Tests")
    const files = [name + ".m", name + "Tests.m"]
    if (name === "Handshake") files.push("Worker.m")
    compile(files, path, ["-framework", "Security", "-Wall", "-Wextra", "-Werror"])
    execFileSync(path, name === "Worker" ? [fixture] : [], { stdio: "inherit", timeout: 30000 })
  }
}
