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
import { dirname, join } from "node:path"
import { test } from "node:test"

import { buildIdOf } from "./blood-app/build-id.mjs"
import { bundleApp, clientLibraries } from "./blood-app/bundle.mjs"
import {
  browserKeyProblems,
  checkRelease,
  missingParts,
  PARTS,
  updateProblems
} from "./blood-app/check.mjs"
import { signApp, unsignedPrograms } from "./blood-app/sign.mjs"
import { BROWSER_KEY_LIBRARY, loadAtStart, startLibrariesOf } from "./blood-app/start-library.mjs"

const onMac = { skip: process.platform === "darwin" ? false : "needs the tools of macOS" }

function machO(id) {
  const file = Buffer.alloc(1200)
  const [header, segment, uuid] = [32, 152, 24]
  file.writeUInt32LE(0xfeedfacf, 0)
  file.writeUInt32LE(2, 16)
  file.writeUInt32LE(segment + uuid, 20)
  file.writeUInt32LE(0x19, header)
  file.writeUInt32LE(segment, header + 4)
  file.writeUInt32LE(1, header + 64)
  file.writeUInt32LE(1024, header + 72 + 48)
  file.writeUInt32LE(0x1b, header + segment)
  file.writeUInt32LE(uuid, header + segment + 4)
  file.fill(id, header + segment + 8, header + segment + uuid)
  file.fill("code", 1024)
  return file
}

function bundled(t, serverFolder = "server/darwin-arm64", libraries) {
  const root = mkdtempSync(join(tmpdir(), "blood-app-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ["updater", "AppIcon.icns", "Assets.car"])
    writeFileSync(join(root, name), name)
  writeFileSync(join(root, "program"), machO("c"))
  mkdirSync(join(root, serverFolder, "bin"), { recursive: true })
  writeFileSync(join(root, serverFolder, "bin/codevisor-server"), machO("s"))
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
  const kept = reasons.filter((key) => key !== "NSMicrophoneUsageDescription")
  assert.ok(kept.length > 0)
  for (const key of kept) assert.equal(info[key], today[key])
  assert.match(info.NSMicrophoneUsageDescription, /call and dictate/)
})

test("the server's agent finds everything where it was", onMac, (t) => {
  const contents = bundled(t)
  const agent = "Library/LaunchAgents/com.851labs.Codevisor.ServerAgent.plist"
  assert.equal(plist(join(contents, agent)).Label, "com.851labs.Codevisor.ServerAgent")
  assert.ok(existsSync(join(contents, "Resources/server/darwin-arm64/bin")))
  for (const program of ["MacOS/Codevisor", "Helpers/codevisor-update"])
    assert.equal(statSync(join(contents, program)).mode & 0o777, 0o755)
})

test("macOS takes the server for the app when it asks for the local network", onMac, (t) => {
  const contents = bundled(t)
  const client = buildIdOf(join(contents, "MacOS/Codevisor"))
  assert.equal(client, "63".repeat(16))
  assert.equal(
    buildIdOf(join(contents, "Resources/server/darwin-arm64/bin/codevisor-server")),
    client
  )
})

test("the client loads what finds the browser's key before anything else", onMac, (t) => {
  const contents = bundled(t)
  const client = join(contents, "MacOS/Codevisor")
  const id = buildIdOf(client)
  assert.match(browserKeyProblems(dirname(contents))[0], /sign-ins in the browser get lost/)
  for (let time = 0; time < 2; time += 1) loadAtStart(client, BROWSER_KEY_LIBRARY)
  assert.deepEqual(startLibrariesOf(client), [BROWSER_KEY_LIBRARY])
  assert.deepEqual(browserKeyProblems(dirname(contents)), [])
  assert.equal(buildIdOf(client), id)
  assert.equal(readFileSync(client).toString("utf8", 1024, 1032), "codecode")
  const long = `@rpath/${"x".repeat(900)}`
  assert.throws(() => loadAtStart(client, long), /The header has room for \d+ bytes/)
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

const CHROMIUM = "Chromium Embedded Framework.framework"

function signedOrder(t, identity) {
  const root = mkdtempSync(join(tmpdir(), "blood-sign-"))
  const folder = join(root, "app")
  const add = (path) => {
    mkdirSync(dirname(join(folder, "Contents", path)), { recursive: true })
    writeFileSync(join(folder, "Contents", path), path)
  }
  for (const name of ["Codevisor", ...libraries]) add(`MacOS/${name}`)
  add("Helpers/codevisor-update")
  add("Resources/server/darwin-arm64/bin/codevisor-server")
  add("Frameworks/WebPage.dylib")
  add(`Frameworks/${CHROMIUM}/Versions/A/Libraries/libvulkan.dylib`)
  add("Frameworks/RiveRuntime.framework/Versions/A/RiveRuntime")
  for (const kind of ["", " (GPU)", " (Renderer)"])
    add(`Frameworks/Codevisor Browser Helper${kind}.app/Contents/Info.plist`)
  writeFileSync(
    join(root, "codesign"),
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$(dirname "$0")/calls"\n',
    { mode: 0o755 }
  )
  const original = process.env.PATH
  t.after(() => {
    process.env.PATH = original
    rmSync(root, { recursive: true, force: true })
  })
  process.env.PATH = `${root}:${original}`
  signApp(folder, { identity })
  const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n")
  const verification = calls.pop()
  const signed = calls.map((call) => {
    const at = call.indexOf(` ${folder}`)
    const path = call.slice(at + 1)
    return { flags: call.slice(0, at), path: path.slice(folder.length + "/Contents/".length) }
  })
  return { signed, verification }
}

const notOnWindows = { skip: process.platform === "win32" }

test("everything inside is signed before what holds it, and the app last", notOnWindows, (t) => {
  const { signed, verification } = signedOrder(t, "fixture")
  const paths = signed.map(({ path }) => path)
  const before = (one, other) => assert.ok(paths.indexOf(one) < paths.indexOf(other), one)
  assert.equal(new Set(paths).size, 12)
  before(`Frameworks/${CHROMIUM}/Versions/A/Libraries/libvulkan.dylib`, `Frameworks/${CHROMIUM}`)
  assert.equal(paths.at(-1), "")
  for (const { flags } of signed)
    assert.ok(flags.startsWith("--force --options runtime --timestamp --sign fixture"))
  assert.ok(verification.startsWith("--verify "))
})

test(
  "the server is signed as the app, so that macOS gives it the same permissions",
  notOnWindows,
  (t) => {
    const { signed } = signedOrder(t, "fixture")
    const named = signed.filter(({ flags }) => flags.includes("--identifier"))
    assert.deepEqual(
      named.map(({ path, flags }) => [path, flags.split(" ").at(-1)]),
      [
        ["Resources/server/darwin-arm64/bin/codevisor-server", "com.851labs.HerdMan"],
        ["Helpers/codevisor-update", "com.851labs.HerdMan.update"]
      ]
    )
  }
)

test("only the app and the page's own process get entitlements", notOnWindows, (t) => {
  const { signed } = signedOrder(t, "fixture")
  const entitled = signed.filter(({ flags }) => flags.includes("--entitlements"))
  assert.deepEqual(
    entitled.map(({ path, flags }) => [path, flags.split("/").slice(-2).join("/")]),
    [
      ["Frameworks/Codevisor Browser Helper (Renderer).app", "ChromiumHelper/entitlements.plist"],
      ["", "release/app-entitlements.plist"]
    ]
  )
})

test("without a certificate nothing asks Apple for a timestamp", notOnWindows, (t) => {
  const { signed } = signedOrder(t, "-")
  for (const { flags } of signed) assert.ok(flags.startsWith("--force --sign -"))
})

test("the check names each part that is missing or empty", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "blood-parts-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  for (const part of PARTS) {
    mkdirSync(dirname(join(folder, part)), { recursive: true })
    writeFileSync(join(folder, part), part)
  }
  assert.deepEqual(missingParts(folder), [])
  const adapter = "Contents/Frameworks/WebPage.dylib"
  const helper =
    "Contents/Frameworks/Codevisor Browser Helper (GPU).app/Contents/MacOS/Codevisor Browser Helper (GPU)"
  rmSync(join(folder, adapter))
  writeFileSync(join(folder, helper), "")
  assert.deepEqual(missingParts(folder).toSorted(), [helper, adapter].toSorted())
  assert.throws(() => checkRelease(folder, { version: "1.0.0", build: 1 }), /WebPage\.dylib/)
})

test("an app that could not update itself is refused", onMac, (t) => {
  const contents = bundled(t)
  const folder = dirname(contents)
  const about = { version: "2.0.0", build: 6 }
  const server = (buildNumber) =>
    writeFileSync(
      join(contents, "Resources/server/darwin-arm64/BUILD.json"),
      JSON.stringify({ version: "2.0.0", buildNumber })
    )
  server(6)
  assert.deepEqual(updateProblems(folder, about), [
    "the key of the update feed isn't the published one"
  ])
  writeFileSync(join(contents, "Resources/server/darwin-arm64/bin/codevisor-server"), machO("s"))
  assert.match(updateProblems(folder, about)[1], /asks for the local network twice/)
  writeFileSync(join(contents, "MacOS/Codevisor"), "")
  assert.match(updateProblems(folder, about)[1], /the client has no LC_UUID/)
  server(5)
  assert.match(updateProblems(folder, about)[0], /the server is 2\.0\.0 \(5\), not 2\.0\.0 \(6\)/)
})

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
