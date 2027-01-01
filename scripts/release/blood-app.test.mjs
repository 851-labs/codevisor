import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { bundleApp } from "./blood-app/bundle.mjs"
import { unsignedPrograms } from "./blood-app/sign.mjs"

const onMac = { skip: process.platform === "darwin" ? false : "needs the tools of macOS" }

function bundled(t, serverFolder = "server/darwin-arm64") {
  const root = mkdtempSync(join(tmpdir(), "blood-app-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ["program", "updater", "AppIcon.icns", "Assets.car"])
    writeFileSync(join(root, name), name)
  mkdirSync(join(root, serverFolder, "bin"), { recursive: true })
  writeFileSync(join(root, serverFolder, "main.js"), "")
  const folder = join(root, "app")
  bundleApp({
    folder,
    program: join(root, "program"),
    updater: join(root, "updater"),
    icons: root,
    server: join(root, "server"),
    version: "2.0.0",
    build: 6,
    publicKey: "a key"
  })
  return join(folder, "Contents")
}

const plist = (path) =>
  JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" }))

test("a Blood app keeps the identity that permissions and Sparkle go by", onMac, (t) => {
  const info = plist(join(bundled(t), "Info.plist"))
  assert.equal(info.CFBundleIdentifier, "com.851labs.HerdMan")
  assert.equal(info.CFBundleExecutable, "Codevisor")
  assert.equal(info.CFBundleVersion, "6")
  assert.equal(info.SUPublicEDKey, "a key")
  assert.deepEqual(info.CFBundleURLTypes[0].CFBundleURLSchemes, ["codevisor"])
})

test("no build setting of Xcode stays in the app's description", onMac, (t) => {
  assert.doesNotMatch(JSON.stringify(plist(join(bundled(t), "Info.plist"))), /\$\(/)
})

test("macOS still asks for permissions with a reason", onMac, (t) => {
  const info = plist(join(bundled(t), "Info.plist"))
  const today = plist(join(import.meta.dirname, "../../apps/macos/Info.plist"))
  const reasons = Object.keys(today).filter((key) => key.endsWith("UsageDescription"))
  assert.ok(reasons.length > 0)
  for (const key of reasons) assert.equal(info[key], today[key])
})

test("the server's agent finds everything where it was", onMac, (t) => {
  const contents = bundled(t)
  const agent = "Library/LaunchAgents/com.851labs.Codevisor.ServerAgent.plist"
  assert.equal(plist(join(contents, agent)).Label, "com.851labs.Codevisor.ServerAgent")
  assert.ok(existsSync(join(contents, "Resources/server/darwin-arm64/bin")))
  for (const program of ["MacOS/Codevisor", "Helpers/codevisor-update"])
    assert.equal(statSync(join(contents, program)).mode & 0o777, 0o755)
})

test("an app without its server isn't packed", onMac, (t) => {
  assert.throws(() => bundled(t, "server"), /There is no server for this Mac/)
})

test("every program of the server that has no signature of ours gets one", onMac, (t) => {
  const server = join(bundled(t), "Resources/server/darwin-arm64")
  copyFileSync("/bin/ls", join(server, "bin/codevisor-server"))
  writeFileSync(join(server, "bin/codevisor"), "#!/bin/sh\n")
  writeFileSync(join(server, "main.js"), "")
  assert.deepEqual(unsignedPrograms(server), [join(server, "bin/codevisor-server")])
})
