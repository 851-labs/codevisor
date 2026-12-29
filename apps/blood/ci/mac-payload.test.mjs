import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { packApp, unpackApp } from "./mac-payload.mjs"

const posix = { skip: process.platform === "win32" }
const env = { GITHUB_RUN_ID: "9007199254740993", GITHUB_RUN_ATTEMPT: "2" }
const app = "Codevisor Blood.app"
const folders = ["MacOS", "Resources", "Helpers", "Frameworks"]
const mib = 1024 * 1024
const samples = [
  { path: "Info.plist", hex: "00ff", mode: 0o644, max: 10 },
  { path: "MacOS/Codevisor Blood", hex: "aabbcc", mode: 0o755, max: 80 },
  { path: "Resources/LICENSE", hex: "01", mode: 0o644, max: 10 },
  { path: "Resources/Preview.icns", hex: "02", mode: 0o644, max: 10 },
  { path: "Resources/Blood-LICENSE.txt", hex: "03", mode: 0o644, max: 10 },
  { path: "Resources/ThirdPartyNotices.txt", hex: "04", mode: 0o644, max: 10 },
  { path: "Resources/THIRD-PARTY-NOTICES.md", hex: "05", mode: 0o644, max: 10 },
  { path: "Resources/UNICODE-LICENSE.txt", hex: "06", mode: 0o644, max: 10 },
  { path: "Helpers/CodevisorReader", hex: "8081", mode: 0o755, max: 190 },
  { path: "Frameworks/BloodImaging.node", hex: "fe", mode: 0o755, max: 2 }
]

const header = Buffer.concat([
  Buffer.from("CVBMAC01"),
  Buffer.from("00200000000000010000000000000002", "hex")
])
const records = [
  "0000000200ff",
  "00000003aabbcc",
  "0000000101",
  "0000000102",
  "0000000103",
  "0000000104",
  "0000000105",
  "0000000106",
  "000000028081",
  "00000001fe"
].map((hex) => Buffer.from(hex, "hex"))
const payload = Buffer.concat([header, ...records])
const digest = sha256(payload)

test("packing writes only the version, build IDs and ordered length-prefixed bytes", posix, (t) => {
  const { contents, file } = stagedApp(t)
  assert.equal(packApp(contents, file, env), digest)
  assert.deepEqual(readFileSync(file), payload)
})

test(
  "unpacking restores the precise unsigned tree and modes with opaque file contents",
  posix,
  (t) => {
    const { file, fresh } = artifact(t)
    const contents = unpackApp(file, fresh, digest, env)
    assert.equal(contents, join(fresh, app, "Contents"))
    assert.deepEqual(readdirSync(fresh), [app])
    assert.deepEqual(readdirSync(dirname(contents)), ["Contents"])

    const expected = [...folders, ...samples.map((sample) => sample.path)]
    assert.deepEqual(new Set(readdirSync(contents, { recursive: true })), new Set(expected))
    for (const path of bundleDirectories(contents)) {
      const info = lstatSync(path)
      assert.ok(info.isDirectory())
      assert.equal(info.mode & 0o7777, 0o755)
    }
    for (const sample of samples) {
      const path = join(contents, sample.path)
      const info = lstatSync(path)
      assert.ok(info.isFile())
      assert.equal(info.nlink, 1)
      assert.equal(info.mode & 0o7777, sample.mode)
      assert.equal(readFileSync(path).toString("hex"), sample.hex)
    }
  }
)

test("both operations require positive canonical build identifiers", posix, (t) => {
  const { contents, file } = stagedApp(t)
  const input = artifact(t)
  for (const key of ["GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"]) {
    for (const value of [undefined, 2, "", "0", "-1", "02", "2.0", "2\n", "18446744073709551616"]) {
      const invalid = { ...env, [key]: value }
      assert.throws(() => packApp(contents, file, invalid), new RegExp(key))
      assert.throws(() => unpackApp(input.file, input.fresh, digest, invalid), new RegExp(key))
    }
  }
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(input.fresh), false)
})

test("a matching digest still requires the exact run ID and original build attempt", posix, (t) => {
  const { file, fresh } = artifact(t)
  const otherRun = { ...env, GITHUB_RUN_ID: "9007199254740992" }
  const retry = { ...env, GITHUB_RUN_ATTEMPT: "3", BLOOD_BUILD_ATTEMPT: "2" }
  assert.throws(() => unpackApp(file, fresh, digest, otherRun), /run ID/)
  assert.throws(() => unpackApp(file, fresh, digest, retry), /attempt/)
  assert.equal(existsSync(fresh), false)
})

test(
  "a caller digest is mandatory and covers even a one-byte change to the last file",
  posix,
  (t) => {
    const { file, fresh } = artifact(t)
    for (const value of [undefined, "", digest + "00", "g".repeat(64), "0".repeat(64)]) {
      assert.throws(() => unpackApp(file, fresh, value, env), /digest/)
    }
    const changed = Buffer.from(payload)
    changed[changed.length - 1] ^= 1
    writeFileSync(file, changed)
    assert.throws(() => unpackApp(file, fresh, digest, env), /digest mismatch/)
    assert.equal(existsSync(fresh), false)
  }
)

test("a valid digest cannot admit bad framing, missing data or appended entries", posix, (t) => {
  const input = workspace(t)
  rejectPayload(input, Buffer.from(payload).fill(0, 0, 1), /version/)
  rejectPayload(input, header.subarray(0, -1), /version/)
  rejectPayload(input, payload.subarray(0, header.length + 3), /Truncated.*length/)
  rejectPayload(input, Buffer.concat([header, Buffer.alloc(4)]), /size.*Info.plist/)
  rejectPayload(input, Buffer.concat([header, ...records.slice(0, -1)]), /Truncated.*length/)
  rejectPayload(input, payload.subarray(0, -1), /Truncated.*entry/)
  rejectPayload(input, Buffer.concat([payload, records[0]]), /Trailing/)
})

test("packing and unpacking reject oversized files in every slot", posix, (t) => {
  const build = stagedApp(t)
  const input = workspace(t)
  for (const [index, sample] of samples.entries()) {
    const path = join(build.contents, sample.path)
    const limit = sample.max * mib
    truncateSync(path, limit + 1)
    rejectBuild(build, /Invalid size/)
    truncateSync(path, 1)

    const prefix = Buffer.alloc(4)
    prefix.writeUInt32BE(limit + 1)
    const previous = records.slice(0, index)
    rejectPayload(input, Buffer.concat([header, ...previous, prefix]), /Invalid size/)
    prefix.writeUInt32BE(limit)
    rejectPayload(input, Buffer.concat([header, ...previous, prefix]), /Truncated.*entry/)
  }
})

test(
  "the 280 MiB payload limit includes framing and applies before digest verification",
  posix,
  (t) => {
    const build = stagedApp(t)
    truncateSync(join(build.contents, "MacOS/Codevisor Blood"), 80 * mib)
    truncateSync(join(build.contents, "Helpers/CodevisorReader"), 190 * mib)
    truncateSync(join(build.contents, "Resources/LICENSE"), 10 * mib - header.length)
    rejectBuild(build, /size for Blood payload/)

    const { file, fresh } = artifact(t)
    truncateSync(file, 280 * mib + 1)
    assert.throws(() => unpackApp(file, fresh, digest, env), /size for Blood payload/)
    assert.equal(existsSync(fresh), false)
  }
)

test("packing rejects signature material and extra, missing or substituted entries", posix, (t) => {
  const build = stagedApp(t)
  for (const name of ["../extra", "_CodeSignature", "Resources/extra", "Helpers/debug"]) {
    const path = join(build.contents, name)
    mkdirSync(path)
    rejectBuild(build, /entries/)
    rmSync(path, { recursive: true })
  }

  const icon = join(build.contents, "Resources/Preview.icns")
  rmSync(icon)
  rejectBuild(build, /entries/)
  writeFileSync(join(build.contents, "Resources/preview.icns"), "wrong case")
  rejectBuild(build, /entries/)
})

test("packing rejects unexpected modes including special permission bits", posix, (t) => {
  const build = stagedApp(t)
  for (const [name, mode] of [
    ["..", 0o775],
    [".", 0o1755],
    ["Frameworks", 0o700],
    ["Info.plist", 0o600],
    ["Resources/LICENSE", 0o755],
    ["MacOS/Codevisor Blood", 0o775],
    ["Helpers/CodevisorReader", 0o644],
    ["Frameworks/BloodImaging.node", 0o754]
  ]) {
    const path = join(build.contents, name)
    const original = lstatSync(path).mode & 0o7777
    chmodSync(path, mode)
    rejectBuild(build, /mode/)
    chmodSync(path, original)
  }
})

test("packing rejects symlinks from the bundle root down to a file", posix, (t) => {
  const build = stagedApp(t)
  const original = join(build.root, "original")
  for (const name of ["..", ".", "Resources", "Helpers/CodevisorReader"]) {
    const path = join(build.contents, name)
    renameSync(path, original)
    symlinkSync(original, path)
    rejectBuild(build, /directory|regular file/)
    rmSync(path)
    renameSync(original, path)
  }
})

test("file slots require nonempty regular files with a single link", posix, (t) => {
  const build = stagedApp(t)
  const path = join(build.contents, "Frameworks/BloodImaging.node")
  const alias = join(build.root, "alias")
  linkSync(path, alias)
  rejectBuild(build, /regular file/)
  rmSync(alias)
  truncateSync(path, 0)
  rejectBuild(build, /size/)
  rmSync(path)
  mkdirSync(path)
  rejectBuild(build, /regular file/)
})

test("unpacking rejects redirected or multiply linked artifacts", posix, (t) => {
  const { root, file, fresh } = artifact(t)
  const alias = join(root, "alias")
  symlinkSync(file, alias)
  assert.throws(() => unpackApp(alias, fresh, digest, env), /regular file/)
  rmSync(alias)
  linkSync(file, alias)
  assert.throws(() => unpackApp(file, fresh, digest, env), /regular file/)
  assert.equal(existsSync(fresh), false)
})

test("packing cannot modify its own tree or overwrite an existing target", posix, (t) => {
  const { contents, file } = stagedApp(t)
  const inside = join(contents, "Resources/payload")
  assert.throws(() => packApp(contents, inside, env), /outside/)
  assert.equal(existsSync(inside), false)
  writeFileSync(file, "earlier")
  assert.throws(() => packApp(contents, file, env), { code: "EEXIST" })
  assert.equal(readFileSync(file, "utf8"), "earlier")
})

test(
  "unpacking requires a new folder and leaves existing directories and links untouched",
  posix,
  (t) => {
    const { root, file, fresh } = artifact(t)
    mkdirSync(fresh)
    assert.throws(() => unpackApp(file, fresh, digest, env), { code: "EEXIST" })
    const alias = join(root, "alias")
    symlinkSync(fresh, alias)
    assert.throws(() => unpackApp(file, alias, digest, env), { code: "EEXIST" })
    assert.ok(lstatSync(alias).isSymbolicLink())
    assert.deepEqual(readdirSync(fresh), [])
  }
)

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "blood-payload-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, file: join(root, "unsigned.bin"), fresh: join(root, "output") }
}

function bundleDirectories(contents) {
  return [dirname(contents), contents, ...folders.map((name) => join(contents, name))]
}

function stagedApp(t) {
  const build = workspace(t)
  const contents = join(build.root, app, "Contents")
  for (const path of bundleDirectories(contents)) {
    mkdirSync(path)
    chmodSync(path, 0o755)
  }
  for (const sample of samples) {
    const path = join(contents, sample.path)
    writeFileSync(path, Buffer.from(sample.hex, "hex"))
    chmodSync(path, sample.mode)
  }
  return { ...build, contents }
}

function artifact(t) {
  const input = workspace(t)
  writeFileSync(input.file, payload)
  return input
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex")
}

function rejectBuild({ contents, file }, reason) {
  assert.throws(() => packApp(contents, file, env), reason)
  assert.equal(existsSync(file), false)
}

function rejectPayload({ file, fresh }, bytes, reason) {
  writeFileSync(file, bytes)
  assert.throws(() => unpackApp(file, fresh, sha256(bytes), env), reason)
  assert.equal(existsSync(fresh), false)
}
