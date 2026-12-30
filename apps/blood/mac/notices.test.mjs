import assert from "node:assert/strict"
import crypto from "node:crypto"
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { standaloneNotices } from "./notices.mjs"

const distribution = "node-v26.15.1-darwin-arm64"
const installed = "node_modules/.bun/clipper-lib@6.4.2/node_modules/clipper-lib"
const linked = "packages/bot-mascot/node_modules/clipper-lib"
const artwork = "packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/FileIcons"
const manifest = { name: "clipper-lib", version: "6.4.2", license: "BSL" }
const nodeText = "Node.js license\r\n\r\n" + "  contributor ©\n".repeat(9000) + "  last notice  \n"
const iconText = "File icons ©\nhttps://creativecommons.org/licenses/by-sa/4.0/\n"
const mitText = "MIT License\nCopyright (c) 2016 Roberto Huertas\nEnd of terms.\n"
const header = ["Angus Johnson", "Timo", "JSBN of Tom Wu", ...Array(61).fill(" "), "End credits"]
const basic = ["Copyright (c) 2005  Tom Wu", "All Rights Reserved.", "Basic terms"]
const extended = ["Copyright (c) 2005-2009  Tom Wu", "All Rights Reserved.", "Extended terms"]
const source = [
  ...header,
  ...Array(68).fill("implementation"),
  ...basic,
  ...Array(714).fill("implementation"),
  ...extended,
  "implementation"
].join("\n")

test("appends complete runtime and artwork notices without including implementation code", (t) => {
  const { options } = fixture(t)
  const text = "Syntax credits" + standaloneNotices(options)

  assert.ok(text.startsWith("Syntax credits\n\n"))
  assert.ok(text.endsWith("\n"))
  const credits = [header, basic, extended].map((group) => group.join("\n"))
  for (const section of [nodeText, iconText, mitText, ...credits])
    assert.equal(text.split(section).length, 2, "Expected one complete " + section.slice(0, 20))
  assert.match(text, /Node\.js v26\.15\.1/)
  assert.match(text, /clipper-lib 6\.4\.2/)
  assert.match(text, /rasterizes the SVG variants.*CC BY-SA 4\.0/s)
  assert.match(text, /Harness logos.*owners' trademarks/s)
  assert.doesNotMatch(text, /implementation|node_modules|Blood fixture|esbuild|sharp|libvips/)
})

test("the complete Boost 1.0 and JSBN terms match the published notices", (t) => {
  const { options } = fixture(t)
  const text = standaloneNotices(options)
  assert.equal(
    licenseDigest(text, /Boost Software License - Version 1\.0.*?DEALINGS IN THE SOFTWARE\.\n/s),
    "16b5cbad500d0dcc91d9351d9fd8c0d0913197074ade1b5186cb0dc318228792"
  )
  assert.equal(
    licenseDigest(text, /Licensing\n---------.*?tjw@cs\.Stanford\.EDU\n/s),
    "ab91d9d80bc00e3f45be7cbb8a19a689af5ca6b68897c3a7a9ab41383cb2d1ca"
  )
})

test("both Bun paths identify one package regardless of link order", (t) => {
  const { options } = fixture(t)
  const absolute = join(options.repo, installed, "clipper.js")
  const modules = new Set([absolute, ...options.modules.toReversed()])
  const text = standaloneNotices({ ...options, modules })
  assert.equal(text.split("clipper-lib 6.4.2").length, 2)
  assert.equal(text, standaloneNotices(options))
})

test("missing or unreviewed dependencies cannot silently ship", (t) => {
  const { options } = fixture(t)
  const build = (modules) => standaloneNotices({ ...options, modules })
  assert.throws(() => build([]), /Expected one linked clipper-lib/)
  assert.throws(() => build("clipper-lib"), /esbuild input paths/)
  for (const other of [
    "node_modules/sharp/lib/index.js",
    "packages/db/node_modules/@vendor/extra/index.js",
    "apps/blood/Node_Modules/extra/index.js",
    installed + "/other.js",
    installed.replace("6.4.2", "6.4.3") + "/clipper.js",
    "node_modules/.bun/extra/node_modules/clipper-lib/clipper.js"
  ]) {
    assert.throws(() => build([...options.modules, other]), /Unreviewed linked module/)
  }
})

test("input paths cannot traverse or conceal a dependency behind a first-party prefix", (t) => {
  const { options } = fixture(t)
  for (const input of [
    "apps/blood/../../node_modules/extra",
    "apps/blood/\\node_modules/extra",
    "apps/blood/file\0.js",
    join(options.repo, "..", "outside.js"),
    options.repo + "/other/../apps/blood/file.js"
  ]) {
    const modules = [...options.modules, input]
    assert.throws(() => standaloneNotices({ ...options, modules }), /module path|absolute notice/)
  }
})

test("an installed alias cannot redirect notice reads outside the checkout", (t) => {
  const { options, base } = fixture(t)
  const alias = join(options.repo, linked)
  const outside = join(base, "other")
  mkdirSync(outside)
  rmSync(alias)
  symlinkSync(outside, alias)
  assert.throws(() => standaloneNotices(options), /clipper-lib destination/)
})

test("the manifest must describe the reviewed package, version and license", (t) => {
  const { options, pkg } = fixture(t)
  for (const change of [{ name: "other" }, { version: "6.5.0" }, { license: "MIT" }]) {
    writeFileSync(pkg, JSON.stringify({ ...manifest, ...change }))
    assert.throws(() => standaloneNotices(options), /Expected clipper-lib 6\.4\.2/)
  }
})

test("same-length edits to any pinned input invalidate the notices", (t) => {
  const { options, files } = fixture(t)
  for (const [path, text] of files) {
    writeFileSync(path, "!" + text.slice(1))
    assert.throws(() => standaloneNotices(options), /SHA-256 mismatch/)
    writeFileSync(path, text)
  }
})

test("the license belongs to the unpacked Apple Silicon distribution", (t) => {
  const { options, base } = fixture(t)
  const license = join(base, "node-v26.15.1-darwin-x64", "LICENSE")
  put(license, nodeText)
  assert.throws(() => standaloneNotices({ ...options, license }), /darwin-arm64\/LICENSE/)
  assert.throws(() => standaloneNotices({ ...options, license: "LICENSE" }), /absolute notice/)
})

test("a license symlink is rejected even when the target has the right digest", (t) => {
  const { options } = fixture(t)
  const { license } = options
  renameSync(license, license + ".original")
  symlinkSync(license + ".original", license)
  assert.throws(() => standaloneNotices(options), { code: "ELOOP" })
})

test("only bounded, single-link regular files with safe modes can supply notices", (t) => {
  const { options } = fixture(t)
  const { license } = options
  const reject = () => assert.throws(() => standaloneNotices(options), /Unsafe notice input/)
  chmodSync(license, 0o666)
  reject()
  chmodSync(license, 0o600)
  linkSync(license, license + ".copy")
  reject()
  rmSync(license + ".copy")
  writeFileSync(license, "")
  reject()
  writeFileSync(license, Buffer.alloc(1024 * 1024))
  reject()
  rmSync(license)
  mkdirSync(license)
  reject()
})

function licenseDigest(text, pattern) {
  const match = text.match(pattern)
  assert.ok(match, "Missing license " + pattern)
  return crypto.createHash("sha256").update(match[0].replace(/\s+/g, " ")).digest("hex")
}

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "Blood fixture "))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const repo = join(base, "repo")
  const license = join(base, distribution, "LICENSE")
  const pkg = join(repo, installed, "package.json")
  const files = new Map([
    [license, nodeText],
    [join(repo, installed, "clipper.js"), source],
    [join(repo, artwork, "NOTICE.md"), iconText],
    [join(repo, artwork, "vscode-icons-MIT.txt"), mitText]
  ])
  for (const [path, content] of files) put(path, content)
  put(pkg, JSON.stringify(manifest))
  mkdirSync(join(repo, dirname(linked)), { recursive: true })
  symlinkSync(join(repo, installed), join(repo, linked))
  fixtureDigests(t)

  const modules = [
    "apps/blood/reader.mjs",
    "packages/bot-mascot/dist/arms/clip.js",
    linked + "/clipper.js"
  ]
  return { base, options: { repo, license, modules }, files, pkg }
}

function put(path, content) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, { mode: 0o600 })
}

function fixtureDigests(t) {
  const pins = new Map([
    [nodeText, "1566d3e45ef9276ddbf693d9eb7e4fa60d25261c13f9feebb800158294d88cc8"],
    [source, "a650c6946682edc1a64016f6553eeb5c32ce45eb7ca0ad5d8221961af011d97c"],
    [iconText, "6865c9915784247ba2ccbbb45bd7d289c7b90c9733b4e4dd0abbfb6af1a51789"],
    [mitText, "c0878418702a1c58790ffbe6b0a4663e62dfd76b693face439a516c80b7514e8"]
  ])
  const { hash } = crypto
  t.mock.method(crypto, "hash", (algorithm, input) => {
    if (algorithm === "sha256" && pins.has(input)) return pins.get(input)
    return hash(algorithm, input)
  })
}

test("a terminal build requires every pinned WebSocket source and the exact dependency version", (t) => {
  const { options } = fixture(t)
  const terminal = (modules) =>
    standaloneNotices({ ...options, terminal: true, modules: [...options.modules, ...modules] })
  const base = "node_modules/.bun/ws@8.18.3/node_modules/ws/lib/"
  assert.throws(() => terminal([]), /Unexpected WebSocket/)
  assert.throws(() => terminal([base + "websocket.js"]), /Unexpected WebSocket/)
  assert.throws(
    () => terminal([base.replace("8.18.3", "9.0.0") + "websocket.js"]),
    /Unreviewed linked module/
  )
})
