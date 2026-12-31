import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { compile } from "./build-reader.mjs"
import { voiceHeader } from "./voice-peer.mjs"

export function testVoiceHost(scratch, peer = false) {
  writeFileSync(join(scratch, "voice_peer.h"), voiceHeader(), { flag: "wx" })
  const program = join(scratch, "VoiceAudioTests")
  const plist = join(scratch, "voice-tests.plist")
  writeFileSync(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.851labs.Codevisor.Blood.TestVoice</string>
<key>NSMicrophoneUsageDescription</key><string>Test WebKit API visibility with a silent track</string>
</dict></plist>`,
    { flag: "wx" }
  )
  compile(["kit/voice_pill.m", "VoiceAudioTests.m"], program, [
    "-iquote",
    join(import.meta.dirname, ".."),
    "-sectcreate",
    "__TEXT",
    "__info_plist",
    plist,
    "-I",
    scratch,
    "-framework",
    "WebKit",
    "-framework",
    "AVFoundation",
    "-Wall",
    "-Wextra",
    "-Werror"
  ])
  execFileSync(program, peer ? ["--peer"] : [], { stdio: "inherit", timeout: 30000 })
}

export function testResetFiles(scratch) {
  const program = join(scratch, "ResetFilesTests")
  compile(["ResetFiles.m", "ResetFilesTests.m"], program, ["-Wall", "-Wextra", "-Werror"])
  execFileSync(program, [], { stdio: "inherit", timeout: 30000 })
}

export function testDeviceReset(scratch) {
  const program = join(scratch, "DeviceResetTests")
  compile(
    [
      "DeviceReset.m",
      "ResetFiles.m",
      "CloudIdentity.m",
      "../notification_sounds.m",
      "DeviceResetTests.m"
    ],
    program,
    [
      "-framework",
      "AVFoundation",
      "-framework",
      "WebKit",
      "-framework",
      "UserNotifications",
      "-Wall",
      "-Wextra",
      "-Werror"
    ]
  )
  execFileSync(program, [], { stdio: "inherit", timeout: 30000 })
}

export function testHost(scratch) {
  testResetFiles(scratch)
  testDeviceReset(scratch)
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
  testVoiceHost(scratch)
  const pill = join(scratch, "VoicePillTests")
  compile(["VoicePillTests.m"], pill, [
    "-iquote",
    join(import.meta.dirname, ".."),
    "-Wall",
    "-Wextra",
    "-Werror"
  ])
  execFileSync(pill, [], { stdio: "inherit", timeout: 30000 })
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
  const plugin = join(scratch, "PluginPaneTests")
  compile(["../plugin_bridge.m", "../plugin_pane.m", "PluginPaneTests.m"], plugin, [
    "-framework",
    "WebKit",
    "-Wall",
    "-Wextra",
    "-Werror"
  ])
  execFileSync(plugin, [], { stdio: "inherit", timeout: 30000 })
  const session = ["address", "prompts", "upload", "download", "session"]
  for (const [name, sources] of Object.entries({
    BrowserAddress: ["address"],
    BrowserPrompts: ["prompts"],
    BrowserUpload: ["upload"],
    BrowserDownload: ["address", "download"],
    BrowserSession: session,
    BrowserPopup: session,
    BrowserHistory: ["address", "history"],
    Browser: [...session, "history", "pane"]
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
