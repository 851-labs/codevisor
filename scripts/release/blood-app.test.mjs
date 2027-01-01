import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { bundleApp, clientLibraries } from "./blood-app/bundle.mjs"
import { signApp, unsignedPrograms } from "./blood-app/sign.mjs"

const onMac = { skip: process.platform === "darwin" ? false : "needs the tools of macOS" }

function bundled(t, serverFolder = "server/darwin-arm64", libraries) {
  const root = mkdtempSync(join(tmpdir(), "blood-app-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ["program", "updater", "AppIcon.icns", "Assets.car"])
    writeFileSync(join(root, name), name)
  mkdirSync(join(root, serverFolder, "bin"), { recursive: true })
  writeFileSync(join(root, serverFolder, "main.js"), "")
  const folder = join(root, "app")
  bundleApp({
    folder,
    libraries: libraries?.map((name) => {
      const file = join(root, name)
      writeFileSync(file, name)
      return file
    }),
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

const libraries = ["libCodevisorMacHost.dylib", "libscreen_channel.dylib"]

test("only requested client libraries sit next to Codevisor", onMac, (t) => {
  const standin = bundled(t)
  const client = bundled(t, "server/darwin-arm64", libraries)
  for (const name of libraries) {
    assert.equal(existsSync(join(standin, "MacOS", name)), false)
    assert.equal(readFileSync(join(client, "MacOS", name), "utf8"), name)
  }
})

test(
  "both client libraries get the app signature before the app and no entitlements",
  {
    skip: process.platform === "win32"
  },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "blood-sign-"))
    const folder = join(root, "app")
    const macOS = join(folder, "Contents/MacOS")
    mkdirSync(macOS, { recursive: true })
    mkdirSync(join(folder, "Contents/Resources/server"), { recursive: true })
    for (const name of ["Codevisor", ...libraries]) writeFileSync(join(macOS, name), name)
    const log = join(root, "calls")
    const tool = join(root, "codesign")
    writeFileSync(tool, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$(dirname "$0")/calls"\n', {
      mode: 0o755
    })
    const original = process.env.PATH
    t.after(() => {
      process.env.PATH = original
      rmSync(root, { recursive: true, force: true })
    })
    process.env.PATH = `${root}:${original}`
    signApp(folder, { identity: "fixture" })
    const calls = readFileSync(log, "utf8").trim().split("\n")
    assert.equal(calls.length, 5)
    const flags = "--force --options runtime --timestamp --sign fixture"
    assert.deepEqual(
      calls.slice(1, 3).toSorted(),
      libraries.map((name) => `${flags} ${join(macOS, name)}`).toSorted()
    )
    assert.ok(calls[3].startsWith(flags) && calls[3].endsWith(` ${folder}`))
    assert.ok(calls[4].startsWith("--verify "))
  }
)

test("a real rehearsal client requires both libraries in its own folder", (t) => {
  assert.deepEqual(clientLibraries(undefined), [])
  const root = mkdtempSync(join(tmpdir(), "blood-client-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const program = join(root, "client")
  writeFileSync(program, "client")
  const expected = libraries.map((name) => join(root, name))
  for (const file of expected) writeFileSync(file, "library")
  assert.deepEqual(clientLibraries(program), expected)
  for (const file of expected) {
    rmSync(file)
    assert.throws(() => clientLibraries(program), { message: `Missing client library: ${file}` })
    writeFileSync(file, "library")
  }
})
