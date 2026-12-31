import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { connectedPlist, releasePlist, stageBlood } from "./stage.mjs"
import { unpackMac, verifyBundle } from "./verify.mjs"

test("only the local Mac app explains microphone use for user-initiated bot calls", () => {
  const env = { GITHUB_RUN_NUMBER: "251", GITHUB_RUN_ATTEMPT: "2" }
  assert.doesNotMatch(releasePlist(env), /NSMicrophoneUsageDescription/)
  assert.match(
    connectedPlist(env),
    /NSMicrophoneUsageDescription<\/key><string>[^<]+start a voice call/
  )
})

test(
  "only the original tested Mac bundle can proceed to signing on a later attempt",
  { skip: process.platform !== "darwin" },
  (t) => {
    const { options, output } = macBuild(t)
    stageBlood(options)
    const archive = join(options.root, "tested.zip")
    execFileSync("/usr/bin/ditto", [
      "--norsrc",
      "-c",
      "-k",
      "--keepParent",
      join(output, "Codevisor Blood.app"),
      archive
    ])
    const destination = join(options.root, "reopened")
    const env = {
      GITHUB_RUN_NUMBER: "731",
      GITHUB_RUN_ATTEMPT: "3",
      BLOOD_BUILD_ATTEMPT: "2",
      BLOOD_BUILD_SHA256: createHash("sha256").update(readFileSync(archive)).digest("hex")
    }
    assert.throws(
      () => unpackMac(archive, destination, { ...env, BLOOD_BUILD_SHA256: "0".repeat(64) }),
      /digest/
    )
    assert.equal(existsSync(destination), false)
    unpackMac(archive, destination, env)
    assert.throws(() => verifyBundle(destination, { ...env, BLOOD_BUILD_ATTEMPT: "1" }), /metadata/)
    const content = join(destination, "Codevisor Blood.app/Contents")
    const binary = join(content, "MacOS/Codevisor Blood")
    chmodSync(binary, 0o777)
    assert.throws(() => verifyBundle(destination, env), /Unsafe permissions/)
    chmodSync(binary, 0o655)
    assert.throws(() => verifyBundle(destination, env), /Unexpected file/)
    chmodSync(binary, 0o755)
    symlinkSync("Info.plist", join(content, "redirect"))
    assert.throws(() => verifyBundle(destination, env), /Unexpected file/)
    rmSync(join(content, "redirect"))
    put(content, "Resources/secret", "unshippable")
    assert.throws(() => verifyBundle(destination, env), /Unexpected or duplicate/)
  }
)

test("macOS ships a fresh preview bundle with release metadata and only distributable files", (t) => {
  const { options, output, contents, binary } = macBuild(t)
  put(contents, "Info.plist", "com.851labs.Codevisor.Blood.Development.private")
  put(contents, "_CodeSignature/CodeResources", "stale signature")
  put(contents, "MacOS/debug-helper", "private")
  put(contents, "Resources/.env", "private")

  assert.equal(stageBlood(options), output)
  assert.deepEqual(readdirSync(output), ["Codevisor Blood.app"])
  const app = join(output, "Codevisor Blood.app")
  assert.deepEqual(readdirSync(app), ["Contents"])
  const staged = join(app, "Contents")
  assert.deepEqual(new Set(readdirSync(staged)), new Set(["Info.plist", "MacOS", "Resources"]))
  assert.deepEqual(readdirSync(join(staged, "MacOS")), ["Codevisor Blood"])
  const executable = join(staged, "MacOS", "Codevisor Blood")
  assert.deepEqual(readFileSync(executable), binary)
  if (process.platform !== "win32") assert.ok(statSync(executable).mode & 0o100)
  checkDocuments(join(staged, "Resources"), ["Preview.icns"])
  assert.deepEqual(readFileSync(join(staged, "Resources/Preview.icns")), appIcon)

  const plist = readFileSync(join(staged, "Info.plist"), "utf8")
  const fields = plist.matchAll(/<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g)
  const values = Object.fromEntries(Array.from(fields, ([, key, value]) => [key, value]))
  assert.equal(values.CFBundleIdentifier, "com.851labs.Codevisor.Blood.Preview")
  assert.equal(values.CFBundleName, "Codevisor Blood")
  assert.equal(values.CFBundleIconFile, "Preview.icns")
  assert.equal(values.CFBundleExecutable, "Codevisor Blood")
  assert.equal(values.CFBundlePackageType, "APPL")
  assert.equal(values.CFBundleShortVersionString, "0.1.731")
  assert.equal(values.CFBundleVersion, "731.2")
  assert.match(values.NSDownloadsFolderUsageDescription, /Download/)
  assert.match(plist, /<key>NSHighResolutionCapable<\/key>\s*<true\s*\/>/)
  assert.doesNotMatch(plist, /Development|private/)
  assert.equal(
    readFileSync(join(contents, "Info.plist"), "utf8"),
    "com.851labs.Codevisor.Blood.Development.private"
  )
})

test("Windows stages the optimized x64 executable and notices from above the SDK bin folder", (t) => {
  const { options, output, build, sdk, binary } = windowsBuild(t)
  put(sdk, "bin/LICENSE", "decoy")
  put(build, "codevisor-blood.pdb", "debug data")
  put(build, "cache/private", "private")
  put(options.root, "tmp/blood/preview-dev/codevisor-blood.exe", "unoptimized")
  put(options.root, "tmp/blood/build/codevisor-blood.exe", "reader")
  put(options.root, "dist/other/product", "keep")

  assert.equal(stageBlood(options), output)
  assert.deepEqual(readFileSync(join(output, "Codevisor Blood.exe")), binary)
  checkDocuments(output, ["Codevisor Blood.exe"])
  assert.equal(readFileSync(join(options.root, "dist/other/product"), "utf8"), "keep")
})

test("a previous preview cannot be reused or replaced", (t) => {
  const { options, output } = windowsBuild(t)
  put(output, "Codevisor Blood.exe", "earlier preview")
  assert.throws(() => stageBlood(options), { code: "EEXIST" })
  assert.deepEqual(readdirSync(output), ["Codevisor Blood.exe"])
  assert.equal(readFileSync(join(output, "Codevisor Blood.exe"), "utf8"), "earlier preview")
})

test("linked build and distribution directories cannot redirect staging", (t) => {
  const { options, output, contents, sdk } = macBuild(t)
  const resources = join(contents, "Resources")
  rmSync(resources, { recursive: true })
  put(sdk, "ThirdPartyNotices.txt", "redirected")
  symlinkSync(sdk, resources, "junction")
  assert.throws(() => stageBlood(options), /directory.*Resources/)
  assert.equal(existsSync(output), false)

  rmSync(resources, { recursive: true })
  put(resources, "ThirdPartyNotices.txt", "syntax")
  put(resources, "Preview.icns", appIcon)
  const redirected = join(sdk, "redirected")
  mkdirSync(redirected)
  symlinkSync(redirected, dirname(output), "junction")
  assert.throws(() => stageBlood(options), /directory.*dist/)
  assert.deepEqual(readdirSync(redirected), [])
})

test("missing or nonregular documents fail before any preview is created", (t) => {
  const { options, build, sdk, output } = windowsBuild(t)
  const unicode = join(sdk, "UNICODE-LICENSE.txt")
  rmSync(unicode)
  assert.throws(() => stageBlood(options), /UNICODE-LICENSE\.txt/)
  assert.equal(existsSync(output), false)

  writeFileSync(unicode, "unicode")
  const notices = join(build, "ThirdPartyNotices.txt")
  rmSync(notices)
  mkdirSync(notices)
  assert.throws(() => stageBlood(options), /regular file.*ThirdPartyNotices/)
  assert.equal(existsSync(output), false)
})

test("only positive GitHub run and attempt numbers can enter the plist", (t) => {
  const { options, output } = macBuild(t)
  for (const key of ["GITHUB_RUN_NUMBER", "GITHUB_RUN_ATTEMPT"]) {
    for (const value of [undefined, "0", "-1", "1.2", "2\n", "3</string>"]) {
      const env = { ...options.env, [key]: value }
      assert.throws(() => stageBlood({ ...options, env }), new RegExp(key))
    }
  }
  assert.equal(existsSync(output), false)
})

test("unsupported runners and unexpected SDK paths fail without a fallback", (t) => {
  const { options, output, sdk } = windowsBuild(t)
  for (const [platform, arch] of [
    ["darwin", "x64"],
    ["win32", "arm64"],
    ["linux", "x64"]
  ]) {
    assert.throws(
      () => stageBlood({ ...options, platform, arch }),
      new RegExp(`${platform}-${arch}`)
    )
  }
  for (const BLOOD_BIN of [undefined, "blood.exe", join(sdk, "blood.exe")]) {
    assert.throws(() => stageBlood({ ...options, env: { BLOOD_BIN } }), /BLOOD_BIN/)
  }
  assert.equal(existsSync(output), false)
})

test("macOS rejects other CPUs, dylibs, iOS executables and truncated or unmapped code", (t) => {
  const build = macBuild(t)
  const { binary } = build
  rejectBinaries(build, [
    [Buffer.from("not a binary"), /arm64 Mach-O/],
    [changed(binary, 4, 0x01000007), /arm64 Mach-O/],
    [changed(binary, 12, 6), /arm64 Mach-O/],
    [changed(binary, 40, 2), /macOS/],
    [changed(binary, 60, 0), /command size/],
    [binary.subarray(0, -1), /truncated Mach-O segment/i],
    [changed(binary, 140, 1), /entry point/]
  ])
})

test("Windows rejects bogus PE offsets, ARM64, DLLs, PE32 and missing executable data", (t) => {
  const build = windowsBuild(t)
  const { binary } = build
  rejectBinaries(build, [
    [Buffer.from("MZ"), /x64 PE/],
    [changed(binary, 60, 0xffffffff), /PE header offset/],
    [changed(binary, peOffset, 0), /x64 PE/],
    [changed(binary, peOffset + 4, 0xaa64, 2), /x64 PE/],
    [changed(binary, peOffset + 22, 0x2022, 2), /x64 PE/],
    [changed(binary, peOffset + 24, 0x10b, 2), /PE32\+/],
    [changed(binary, peOffset + 24 + 68, 3, 2), /GUI subsystem/],
    [binary.subarray(0, -1), /truncated PE section/],
    [changed(binary, peOffset + 40, 0x3000), /entry point/]
  ])
})

function checkDocuments(folder, extra = []) {
  const expected = {
    "ThirdPartyNotices.txt": "syntax\r\n",
    LICENSE: "repository",
    "Blood-LICENSE.txt": "blood",
    "THIRD-PARTY-NOTICES.md": "See [LICENSE](Blood-LICENSE.txt)",
    "UNICODE-LICENSE.txt": "unicode"
  }
  assert.deepEqual(new Set(readdirSync(folder)), new Set([...Object.keys(expected), ...extra]))
  for (const [name, data] of Object.entries(expected)) {
    assert.equal(readFileSync(join(folder, name), "utf8"), data)
  }
}

function rejectBinaries({ options, path, output }, cases) {
  for (const [bytes, message] of cases) {
    writeFileSync(path, bytes)
    assert.throws(() => stageBlood(options), message)
    assert.equal(existsSync(output), false)
  }
}

function changed(binary, offset, value, size = 4) {
  const bytes = Buffer.from(binary)
  bytes.writeUIntLE(value, offset, size)
  return bytes
}

function put(folder, name, data) {
  const path = join(folder, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data, { mode: 0o600 })
  return path
}

function workspace(t) {
  const temp = mkdtempSync(join(tmpdir(), "blood preview-"))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, "checkout")
  const sdk = join(temp, "Blood SDK")
  put(root, "LICENSE", "repository")
  put(sdk, "LICENSE", "blood")
  put(sdk, "THIRD-PARTY-NOTICES.md", "See [LICENSE](LICENSE)")
  put(sdk, "UNICODE-LICENSE.txt", "unicode")
  return { root, sdk, build: join(root, "tmp/blood/preview"), output: join(root, "dist/blood") }
}

const appIcon = readFileSync(new URL("../brand/Preview.icns", import.meta.url))

test("staging refuses an icon different from the reviewed Mac artwork", (t) => {
  const { options, contents, output } = macBuild(t)
  const edited = Buffer.from(appIcon)
  edited[edited.length - 1] ^= 1
  put(contents, "Resources/Preview.icns", edited)
  assert.throws(() => stageBlood(options), /application icon/)
  assert.equal(existsSync(output), false)
})

function macBuild(t) {
  const workspacePaths = workspace(t)
  const { root, sdk, build } = workspacePaths
  const env = {
    BLOOD_BIN: put(sdk, "blood", "compiler"),
    GITHUB_RUN_NUMBER: "731",
    GITHUB_RUN_ATTEMPT: "2"
  }
  const options = { root, env, platform: "darwin", arch: "arm64" }
  const contents = join(build, "Codevisor Blood.app/Contents")
  const binary = machO()
  const path = put(contents, "MacOS/Codevisor Blood", binary)
  put(contents, "Resources/ThirdPartyNotices.txt", "syntax\r\n")
  put(contents, "Resources/Preview.icns", appIcon)
  put(root, "apps/blood/brand/Preview.icns", appIcon)
  return { ...workspacePaths, options, contents, binary, path }
}

function windowsBuild(t) {
  const workspacePaths = workspace(t)
  const { root, sdk, build } = workspacePaths
  const env = { BLOOD_BIN: put(sdk, "bin/blood.exe", "compiler") }
  const options = { root, env, platform: "win32", arch: "x64" }
  const binary = pe()
  const path = put(build, "codevisor-blood.exe", binary)
  put(build, "ThirdPartyNotices.txt", "syntax\r\n")
  return { ...workspacePaths, options, binary, path }
}

function machO() {
  const bytes = Buffer.alloc(256)
  bytes.writeUInt32LE(0xfeedfacf)
  bytes.writeUInt32LE(0x0100000c, 4)
  bytes.writeUInt32LE(2, 12)
  bytes.writeUInt32LE(3, 16)
  bytes.writeUInt32LE(120, 20)
  bytes.writeUInt32LE(0x32, 32)
  bytes.writeUInt32LE(24, 36)
  bytes.writeUInt32LE(1, 40)
  bytes.writeUInt32LE(0x80000028, 56)
  bytes.writeUInt32LE(24, 60)
  bytes.writeBigUInt64LE(192n, 64)
  bytes.writeUInt32LE(0x19, 80)
  bytes.writeUInt32LE(72, 84)
  bytes.write("__TEXT", 88)
  bytes.writeBigUInt64LE(BigInt(bytes.length), 128)
  bytes.writeUInt32LE(5, 140)
  return bytes
}

const peOffset = 0x10080

function pe() {
  const bytes = Buffer.alloc(0x10400)
  bytes.write("MZ")
  bytes.writeUInt32LE(peOffset, 60)
  bytes.write("PE\0\0", peOffset)
  bytes.writeUInt16LE(0x8664, peOffset + 4)
  bytes.writeUInt16LE(1, peOffset + 6)
  bytes.writeUInt16LE(240, peOffset + 20)
  bytes.writeUInt16LE(0x22, peOffset + 22)
  const optional = peOffset + 24
  bytes.writeUInt16LE(0x20b, optional)
  bytes.writeUInt32LE(0x1000, optional + 16)
  bytes.writeUInt16LE(2, optional + 68)
  const section = optional + 240
  bytes.write(".text", section)
  bytes.writeUInt32LE(0x1000, section + 12)
  bytes.writeUInt32LE(512, section + 16)
  bytes.writeUInt32LE(0x10200, section + 20)
  bytes.writeUInt32LE(0x60000020, section + 36)
  return bytes
}
