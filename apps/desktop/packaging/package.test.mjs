import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, posix } from "node:path"
import { test } from "node:test"
import { crc32, inflateRawSync } from "node:zlib"

import { developmentBundle } from "../dev-bundle.mjs"
import { packageDesktop } from "./desktop.mjs"
import { linux, mac, windows } from "./fixtures.mjs"
import { pngIcon } from "./icons.mjs"
import { desktopResources } from "./resources.mjs"

const winTarget = "x86_64-pc-windows-msvc"
const macTarget = "aarch64-apple-darwin"
const linuxTarget = "x86_64-unknown-linux-gnu"

function projectPng(size) {
  const path = "../../cloud/assets/icons/codevisor-" + size + ".png"
  return readFileSync(new URL(path, import.meta.url))
}

function section(text, heading) {
  const [first, ...lines] = text.trimEnd().split(/\r?\n/)
  assert.equal(first, heading)
  const values = new Map()
  for (const line of lines) {
    const split = line.indexOf("=")
    assert.ok(split > 0)
    const key = line.slice(0, split)
    assert.equal(values.has(key), false)
    values.set(key, line.slice(split + 1))
  }
  return values
}

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "Rust Alpha "))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const out = join(root, "packages")
  mkdirSync(out)
  const input = join(root, "target", winTarget, "release")
  mkdirSync(input, { recursive: true })

  function build(target, bytes, filename = "codevisor-desktop", output = out) {
    const binary = join(input, filename)
    writeFileSync(binary, bytes, { mode: 0o600 })
    return packageDesktop(["--binary", binary, "--target", target, "--out", output])
  }
  return { input, out, root, build }
}

function unpack(zip) {
  const end = zip.length - 22
  assert.equal(zip.readUInt32LE(end), 0x06054b50)
  const count = zip.readUInt16LE(end + 10)
  let cursor = zip.readUInt32LE(end + 16)
  assert.equal(cursor + zip.readUInt32LE(end + 12), end)
  const files = new Map()
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(cursor), 0x02014b50)
    const length = zip.readUInt16LE(cursor + 28)
    const path = zip.toString("utf8", cursor + 46, cursor + 46 + length)
    assert.match(path, /^Codevisor Rust Alpha(?:\.app)?(?:\/[A-Za-z0-9][\w. -]*)+$/)
    const local = zip.readUInt32LE(cursor + 42)
    assert.equal(zip.readUInt32LE(local), 0x04034b50)
    assert.equal(zip.readUInt16LE(local + 8), 8)
    assert.equal(zip.readUInt16LE(local + 12), 0x21)
    assert.equal(zip[cursor + 5], 3)
    assert.deepEqual(zip.subarray(local + 4, local + 28), zip.subarray(cursor + 6, cursor + 30))
    assert.equal(zip.toString("utf8", local + 30, local + 30 + length), path)
    const start = local + 30 + length + zip.readUInt16LE(local + 28)
    const bytes = inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(cursor + 20)))
    assert.equal(bytes.length, zip.readUInt32LE(cursor + 24))
    assert.equal(crc32(bytes), zip.readUInt32LE(cursor + 16))
    assert.equal(files.has(path), false)
    files.set(path, { bytes, mode: zip.readUInt16LE(cursor + 40) })
    cursor += 46 + length + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32)
  }
  assert.equal(cursor, end)
  return files
}

test("packages an explicit cargo xwin executable without sibling artifacts or host paths", async (t) => {
  const { input, build, root } = workspace(t)
  writeFileSync(join(input, "codevisor-desktop.pdb"), "debug")
  writeFileSync(join(input, ".env"), "fixture")
  const binary = windows(0x8664, 0x10080)
  const result = await build(winTarget, binary, "codevisor-desktop.exe")
  const [folder, archive] = result.split("\n")
  assert.equal(basename(folder), "Codevisor Rust Alpha")
  assert.equal(basename(archive), "Codevisor-Rust-Alpha-x86_64-pc-windows-msvc.zip")
  const zip = readFileSync(archive)
  const files = unpack(zip)
  const exe = files.get("Codevisor Rust Alpha/codevisor-desktop.exe")
  assert.deepEqual(exe.bytes, binary)
  assert.deepEqual(readFileSync(join(input, "codevisor-desktop.exe")), binary)
  assert.equal(exe.mode, 0o100755)
  checkExplorerIcon(files)
  for (const [path, entry] of files) {
    assert.match(
      path,
      /^Codevisor Rust Alpha\/(?:codevisor-desktop\.(exe|ico)|desktop\.ini|LICENSE|[\w-]+\.txt|FileIcons\/[\w.-]+)$/
    )
    assert.deepEqual(readFileSync(join(folder, "..", path)), entry.bytes)
    if (entry !== exe) assert.equal(entry.mode, 0o100644)
  }
  const second = await build(winTarget, binary, "codevisor-desktop.exe", join(root, "other"))
  assert.deepEqual(readFileSync(second.split("\n")[1]), zip)
})

function checkExplorerIcon(files) {
  const metadata = files.get("Codevisor Rust Alpha/desktop.ini").bytes
  assert.equal(metadata.readUInt16LE(), 0xfeff)
  const info = section(metadata.subarray(2).toString("utf16le"), "[.ShellClassInfo]")
  assert.equal(info.get("InfoTip"), "Codevisor Rust Alpha")
  assert.equal(info.get("IconResource"), ".\\codevisor-desktop.ico,0")
  const icon = files.get("Codevisor Rust Alpha/codevisor-desktop.ico").bytes
  assert.equal(icon.readUInt16LE(), 0)
  assert.equal(icon.readUInt16LE(2), 1)
  const sizes = [32, 64, 128, 256]
  assert.equal(icon.readUInt16LE(4), sizes.length)
  let offset = 6 + sizes.length * 16
  for (const [index, size] of sizes.entries()) {
    const entry = 6 + index * 16
    assert.equal(icon[entry] || 256, size)
    assert.equal(icon[entry + 1] || 256, size)
    assert.equal(icon.readUInt16LE(entry + 4), 1)
    assert.equal(icon.readUInt16LE(entry + 6), 32)
    const length = icon.readUInt32LE(entry + 8)
    assert.equal(icon.readUInt32LE(entry + 12), offset)
    assert.deepEqual(icon.subarray(offset, offset + length), projectPng(size))
    offset += length
  }
  assert.equal(offset, icon.length)
}

test("stages a Linux PIE with executable permissions and embedded asset notices", async (t) => {
  const { build } = workspace(t)
  const binary = linux()
  const [folder, archive] = (await build(linuxTarget, binary)).split("\n")
  const executable = join(folder, "codevisor-desktop")
  if (process.platform !== "win32") assert.equal(statSync(executable).mode & 0o777, 0o755)
  const files = unpack(readFileSync(archive))
  const file = (path) => files.get("Codevisor Rust Alpha/" + path)
  assert.deepEqual(file("codevisor-desktop").bytes, binary)
  assert.equal(file("codevisor-desktop").mode, 0o100755)
  assert.match(file("LICENSE").bytes.toString(), /GNU AFFERO/)
  assert.match(file("PdfFonts-LICENSE.txt").bytes.toString(), /PDFium Authors/)
  assert.match(file("PdfCMaps-LICENSE.txt").bytes.toString(), /Adobe/)
  assert.match(file("FileIcons/NOTICE.md").bytes.toString(), /CC BY-SA/)
  assert.match(
    file("FileIcons/vscode-icons-MIT.txt").bytes.toString(),
    /Permission is hereby granted/
  )
  assert.match(file("JetBrainsMono-LICENSE.txt").bytes.toString(), /OPEN FONT LICENSE/i)
  assert.match(file("NerdFontsSymbols-LICENSE.txt").bytes.toString(), /Ryan L McIntyre/)
  assert.match(file("HarnessIcons-NOTICES.txt").bytes.toString(), /Vendor marks/)
  assert.match(file("LobeIcons-LICENSE.txt").bytes.toString(), /Permission is hereby granted/)
})

test("the Linux launcher uses %k and shares its app ID with hicolor", async (t) => {
  const { build, root } = workspace(t)
  const [folder, archive] = (await build(linuxTarget, linux())).split("\n")
  const files = unpack(readFileSync(archive))
  const launcher = "share/applications/dev.codevisor.desktop.alpha.desktop"
  const desktop = files.get("Codevisor Rust Alpha/" + launcher)
  assert.deepEqual(desktop.bytes, readFileSync(join(folder, launcher)))
  const entry = section(desktop.bytes.toString(), "[Desktop Entry]")
  assert.equal(entry.get("Type"), "Application")
  assert.equal(entry.get("Name"), "Codevisor Rust Alpha")
  assert.equal(entry.get("Terminal"), "false")
  assert.equal(entry.has("MimeType"), false)
  assert.equal(entry.has("Path"), false)
  const command = entry.get("Exec")
  assert.match(command, /^\/bin\/sh -c "(?:[^"\\$%]|\\\\["$])+" sh %k$/)
  assert.match(command, /\\\\\$1/)
  const relative = command.match(/\/(\.\.\/[^\\"]*codevisor-desktop)/)[1]
  assert.equal(posix.join(posix.dirname(launcher), relative), "codevisor-desktop")
  const id = posix.basename(launcher, ".desktop")
  assert.equal(entry.get("StartupWMClass"), id)
  assert.equal(entry.get("Icon"), id)
  for (const size of [32, 64, 128, 256]) {
    const path = "share/icons/hicolor/" + size + "x" + size + "/apps/" + id + ".png"
    const icon = files.get("Codevisor Rust Alpha/" + path)
    assert.equal(icon.mode, 0o100644)
    assert.deepEqual(icon.bytes, projectPng(size))
    assert.deepEqual(readFileSync(join(folder, path)), icon.bytes)
  }
  const moved = join(root, "β & $folder's %k")
  const second = await build(linuxTarget, linux(), "codevisor-desktop", moved)
  assert.deepEqual(readFileSync(second.split("\n")[1]), readFileSync(archive))
})

test("macOS exposes only the Rust Alpha callback and web content exception with a signing entitlement", async (t) => {
  const { build } = workspace(t)
  const binary = mac()
  const [folder, archive] = (await build(macTarget, binary)).split("\n")
  assert.equal(basename(folder), "Codevisor Rust Alpha.app")
  const files = unpack(readFileSync(archive))
  const file = (path) => files.get("Codevisor Rust Alpha.app/Contents/" + path)
  const executable = file("MacOS/Codevisor Rust Alpha")
  assert.deepEqual(executable.bytes, binary)
  assert.equal(executable.mode, 0o100755)
  const plist = file("Info.plist").bytes.toString()
  const iconName = plist.match(/<key>CFBundleIconFile<\/key><string>([^<]+)<\/string>/)[1]
  const icon = file("Resources/" + iconName).bytes
  assert.equal(icon.toString("latin1", 0, 4), "icns")
  assert.equal(icon.readUInt32BE(4), icon.length)
  assert.equal(icon.toString("latin1", 8, 12), "ic08")
  assert.equal(icon.readUInt32BE(12), icon.length - 8)
  const original = readFileSync(new URL("../../www/public/codevisor-icon.png", import.meta.url))
  assert.deepEqual(icon.subarray(16), original)
  assert.deepEqual(readFileSync(join(folder, "Contents/Resources", iconName)), icon)
  assert.match(
    plist,
    /<key>CFBundleIdentifier<\/key><string>com\.851labs\.Codevisor\.Rust\.Alpha<\/string>/
  )
  assert.match(plist, /<key>CFBundleExecutable<\/key><string>Codevisor Rust Alpha<\/string>/)
  assert.match(
    plist,
    /<key>CFBundleURLSchemes<\/key><array><string>codevisor-dev-d45f39c0ae<\/string><\/array>/
  )
  assert.match(plist, /NSMicrophoneUsageDescription/)
  assert.match(plist, /NSLocalNetworkUsageDescription/)
  assert.match(plist, /NSAllowsArbitraryLoadsInWebContent/)
  assert.doesNotMatch(plist, /NSAllowsArbitraryLoads<|SUFeedURL|<string>codevisor<\//)
  assert.match(
    file("Resources/audio-input.plist").bytes.toString(),
    /com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/
  )
  assert.match(file("Resources/LICENSE").bytes.toString(), /GNU AFFERO/)
})

test("dev bundles can reuse the macOS resources without packaging launch data", () => {
  const bundle = developmentBundle("/checkout/sample", "/private/profile", "http://127.0.0.1:4050")
  const resources = new Map(desktopResources("darwin", bundle))
  const plist = resources.get("Contents/Info.plist")
  for (const value of [bundle.name, bundle.identifier, bundle.scheme]) {
    assert.ok(plist.includes("<string>" + value + "</string>"))
  }
  assert.doesNotMatch(plist, /\/private|127\.0\.0\.1|com\.851labs\.Codevisor\.Rust\.Alpha/)
  assert.ok(resources.has("Contents/Resources/AppIcon.icns"))
  assert.equal(
    [...resources.keys()].some((name) => name.endsWith(".json")),
    false
  )
})

test("rejects a wrong-sized, incomplete or damaged PNG before embedding it", () => {
  const png = projectPng(64)
  assert.throws(() => pngIcon(png, 32), /32×32/)
  assert.throws(() => pngIcon(png.subarray(0, -12), 64), /64×64/)
  png[png.length - 1] ^= 1
  assert.throws(() => pngIcon(png, 64), /64×64/)
})

test("refuses stale or occupied output without replacing an existing app", async (t) => {
  const { out, build } = workspace(t)
  const original = linux()
  const [folder] = (await build(linuxTarget, original)).split("\n")
  await assert.rejects(build(linuxTarget, mac()), { code: "EEXIST" })
  assert.deepEqual(readFileSync(join(folder, "codevisor-desktop")), original)
  assert.deepEqual(readdirSync(out), [linuxTarget])
})

test("keeps sibling target packages independent when the input path is reused", async (t) => {
  const { build } = workspace(t)
  const clients = [
    ["x86_64-apple-darwin", mac(0x01000007), "Contents/MacOS/Codevisor Rust Alpha"],
    ["aarch64-unknown-linux-gnu", linux(183), "codevisor-desktop"],
    ["aarch64-pc-windows-msvc", windows(0xaa64), "codevisor-desktop.exe"]
  ]
  const staged = []
  for (const [target, bytes, path] of clients) {
    const input = path.endsWith(".exe") ? path : "codevisor-desktop"
    const [folder] = (await build(target, bytes, input)).split("\n")
    staged.push([join(folder, path), bytes])
  }
  for (const [path, bytes] of staged) assert.deepEqual(readFileSync(path), bytes)
})

test("rejects ambiguous or unsupported inputs before staging", async (t) => {
  const { build, out } = workspace(t)
  await assert.rejects(packageDesktop(["--target", linuxTarget]), /--binary/)
  await assert.rejects(
    packageDesktop(["--target", linuxTarget, "--target", macTarget]),
    /Duplicate/
  )
  await assert.rejects(build("../outside", linux()), /unsupported --target/)
  await assert.rejects(
    build(linuxTarget, linux(), "codevisor-desktop", join(out, "line\nbreak")),
    /single-line output/
  )
  await assert.rejects(build(winTarget, windows(), "helper.exe"), /codevisor-desktop\.exe/)
  await assert.rejects(
    build(linuxTarget, linux(), "codevisor-desktop.exe"),
    /named codevisor-desktop/
  )
  assert.deepEqual(readdirSync(out), [])
})

test("distinguishes native architectures, operating systems, DLLs, libraries and truncated files", async (t) => {
  const { build, out } = workspace(t)
  const dll = windows()
  dll.writeUInt16LE(0x2022, 0x78 + 22)
  const ios = mac()
  ios.writeUInt32LE(2, 40)
  const library = linux()
  library.writeBigUInt64LE(0n, 24)
  const musl = linux()
  musl.write("/lib/ld-musl-x86_64.so.1\0", 176)
  const fake = windows()
  fake.write("stub", 0x78)
  const badEntry = mac()
  badEntry.writeUInt32LE(1, 140)
  const consoleApp = windows()
  consoleApp.writeUInt16LE(3, 0x78 + 24 + 68)
  const cases = [
    [linuxTarget, mac(), /ELF signature/],
    [macTarget, linux(), /Mach-O/],
    [winTarget, linux(), /DOS header/],
    [macTarget, mac(0x01000007), /architecture/],
    [linuxTarget, linux(183), /architecture/],
    [winTarget, windows(0xaa64), /architecture/],
    [winTarget, fake, /PE signature/],
    [winTarget, consoleApp, /GUI subsystem/],
    [winTarget, dll, /DLL/],
    [winTarget, windows().subarray(0, 512), /truncated PE/],
    [macTarget, ios, /macOS platform/],
    [macTarget, badEntry, /entry point/],
    [macTarget, mac().subarray(0, 240), /truncated Mach-O/],
    [linuxTarget, library, /entry point/],
    [linuxTarget, musl, /GNU\/Linux/],
    [linuxTarget, linux().subarray(0, 240), /truncated ELF/]
  ]
  for (const [target, bytes, reason] of cases) {
    const file = target === winTarget ? "codevisor-desktop.exe" : "codevisor-desktop"
    await assert.rejects(build(target, bytes, file), reason)
  }
  assert.deepEqual(readdirSync(out), [])
})
