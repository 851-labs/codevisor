import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { crc32, deflateSync } from "node:zlib"

import { buildWindowsPreview } from "./icon.mjs"

const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]

test("Windows preview icons", { skip: process.platform !== "win32" }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood icons-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const images = sizes.map(png)
  const empty = compile(root, images[0])
  const ico = iconFile(images)

  await t.test(
    "the packaged GUI keeps the console entry point and all original icon resolutions",
    () => {
      const binary = join(root, "Standalone Preview.exe")
      buildWindowsPreview(binary, (path) => writeFileSync(path, empty))
      const preview = readFileSync(binary)
      assert.equal(head(empty).readUInt16LE(68), 3)
      assert.equal(head(preview).readUInt16LE(68), 2)
      assert.equal(head(preview).readUInt32LE(16), head(empty).readUInt32LE(16))
      const original = readFileSync(new URL("../brand/Preview.ico", import.meta.url))
      const pngs = sizes.map((_, i) => {
        const offset = 6 + i * 16
        const start = original.readUInt32LE(offset + 12)
        return original.subarray(start, start + original.readUInt32LE(offset + 8))
      })
      const entries = resources(preview)
      assert.deepEqual(entries.get("14/1/0"), group(pngs))
      pngs.forEach((data, i) => assert.deepEqual(entries.get(`3/${i + 1}/0`), data))
      assert.equal(spawnSync(binary, []).status, 0)
      assert.throws(
        () =>
          buildWindowsPreview(binary, () => {
            throw new Error("compile failed")
          }),
        /compile failed/
      )
      assert.deepEqual(readFileSync(binary), preview)
    }
  )

  await t.test("an empty executable receives group 1 and all ten exact PNGs", () => {
    const updated = embed(root, empty, ico)
    const expected = new Map([["14/1/0", group(images)]])
    images.forEach((image, i) => expected.set(`3/${i + 1}/0`, image))
    assert.deepEqual(resources(updated), expected)
    embed(root, updated, ico, /conflicting/)
  })

  await t.test(
    "unrelated localized resources survive, including icon IDs outside the range",
    () => {
      const input = fixture(root, empty, 2, 11)
      const result = resources(embed(root, input, ico))
      assert.deepEqual(result.get("10/1/1036"), images[0])
      assert.deepEqual(result.get("3/11/1036"), images[0])
      assert.deepEqual(result.get("14/2/1036"), group([images[0]], 11))
    }
  )

  await t.test("either a localized group or the last icon ID blocks the entire update", () => {
    embed(root, fixture(root, empty, 1, 11), ico, /conflicting/)
    embed(root, fixture(root, empty, 2, 10), ico, /conflicting/)
  })

  await t.test(
    "malformed directories and overlapping or overflowing ranges leave the EXE intact",
    () => {
      const firstImage = ico.readUInt32LE(18)
      for (const [offset, value, width] of [
        [2, 2, 2],
        [4, 9, 2],
        [6, 20, 1],
        [7, 32, 1],
        [14, 0xffffffff, 4],
        [18, firstImage - 1, 4],
        [34, firstImage, 4],
        [34, 0xffffffff, 4]
      ]) {
        const invalid = Buffer.from(ico)
        invalid.writeUIntLE(value, offset, width)
        embed(root, empty, invalid, /ICO/)
      }
      embed(root, empty, ico.subarray(0, -1), /ICO/)
    }
  )

  await t.test(
    "the last PNG must have matching dimensions, valid checksums and complete chunks",
    () => {
      const last = images.at(-1)
      const corrupt = Buffer.from(last)
      corrupt[corrupt.length - 1] ^= 1
      const noData = Buffer.concat([last.subarray(0, 33), last.subarray(-12)])
      const oversized = Buffer.from(last)
      oversized.writeUInt32BE(0xffffffff, 33)
      for (const image of [png(128), corrupt, noData, oversized, last.subarray(0, -12)]) {
        embed(root, empty, iconFile(images.with(images.length - 1, image)), /256px PNG/)
      }
    }
  )

  await t.test("a non-executable cannot be rewritten", () => {
    embed(root, Buffer.from("MZ"), ico, /executable/)
  })
})

function head(bytes) {
  return bytes.subarray(bytes.readUInt32LE(60) + 24)
}

function compile(cwd, sample) {
  const source = join(import.meta.dirname, "icon-win.c")
  const flags = ["/nologo", "/W4", "/WX"]
  execFileSync("cl.exe", [...flags, source, "user32.lib", "gdi32.lib", "/Fe:icon-win.exe"], { cwd })
  writeFileSync(join(cwd, "empty.c"), "int main(void) { return 0; }\n")
  execFileSync("cl.exe", [...flags, "empty.c", "/link", "/MANIFEST:NO"], { cwd })
  writeFileSync(join(cwd, "seed.c"), seedSource(sample))
  execFileSync("cl.exe", [...flags, "seed.c"], { cwd })
  return readFileSync(join(cwd, "empty.exe"))
}

function seedSource(sample) {
  return `#define UNICODE
#include <windows.h>
#include <stdlib.h>

int wmain(int argc, wchar_t **argv) {
    if (argc != 4) return 1;
    WORD groupId = (WORD)_wtoi(argv[2]);
    WORD iconId = (WORD)_wtoi(argv[3]);
    BYTE png[] = {${sample.join(",")}};
    WORD group[] = {0, 1, 1, 0x1010, 0, 1, 32, (WORD)sizeof(png), 0, 0};
    group[9] = iconId;
    HANDLE update = BeginUpdateResourceW(argv[1], FALSE);
    if (!update) return 1;
    BOOL ok = UpdateResourceW(update, RT_RCDATA, MAKEINTRESOURCEW(1), 1036, png, sizeof(png)) &&
        UpdateResourceW(update, RT_ICON, MAKEINTRESOURCEW(iconId), 1036, png, sizeof(png)) &&
        UpdateResourceW(update, RT_GROUP_ICON, MAKEINTRESOURCEW(groupId), 1036, group, sizeof(group));
    return !EndUpdateResourceW(update, !ok) || !ok;
}
`
}

function fixture(cwd, empty, groupId, iconId) {
  const path = join(cwd, "fixture.exe")
  writeFileSync(path, empty)
  execFileSync(join(cwd, "seed.exe"), [path, String(groupId), String(iconId)], { cwd })
  return readFileSync(path)
}

function embed(root, original, icon, failure) {
  const cwd = mkdtempSync(join(root, "preview-"))
  const exe = join(cwd, "試験 Preview.exe")
  const ico = join(cwd, "画像 Icon.ico")
  writeFileSync(exe, original)
  writeFileSync(ico, icon)
  const result = spawnSync(join(root, "icon-win.exe"), [exe, ico], { cwd, encoding: "utf8" })
  assert.ifError(result.error)
  const updated = readFileSync(exe)
  if (!failure) {
    assert.equal(result.status, 0, result.stderr)
    return updated
  }
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, failure)
  assert.deepEqual(updated, original)
  return updated
}

function iconFile(images) {
  const directory = Buffer.alloc(6 + images.length * 16)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(images.length, 4)
  let offset = directory.length
  images.forEach((image, i) => {
    const entry = 6 + 16 * i
    directory[entry] = sizes[i] % 256
    directory[entry + 1] = sizes[i] % 256
    directory.writeUInt16LE(1, entry + 4)
    directory.writeUInt16LE(32, entry + 6)
    directory.writeUInt32LE(image.length, entry + 8)
    directory.writeUInt32LE(offset, entry + 12)
    offset += image.length
  })
  return Buffer.concat([directory, ...images])
}

function group(images, firstId = 1) {
  const bytes = Buffer.alloc(6 + 14 * images.length)
  bytes.writeUInt16LE(1, 2)
  bytes.writeUInt16LE(images.length, 4)
  images.forEach((image, i) => {
    const entry = 6 + 14 * i
    bytes[entry] = sizes[i] % 256
    bytes[entry + 1] = sizes[i] % 256
    bytes.writeUInt16LE(1, entry + 4)
    bytes.writeUInt16LE(32, entry + 6)
    bytes.writeUInt32LE(image.length, entry + 8)
    bytes.writeUInt16LE(firstId + i, entry + 12)
  })
  return bytes
}

function png(side) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(side)
  header.writeUInt32BE(side, 4)
  header[8] = 8
  header[9] = 6
  const stride = 1 + 4 * side
  const pixels = Buffer.alloc(side * stride, 255)
  for (let row = 0; row < side; row++) pixels[row * stride] = 0
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0))
  ])
}

function chunk(type, bytes) {
  const result = Buffer.alloc(bytes.length + 12)
  result.writeUInt32BE(bytes.length)
  result.write(type, 4)
  bytes.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}

function resources(exe) {
  const pe = exe.readUInt32LE(60)
  const sections = pe + 24 + exe.readUInt16LE(pe + 20)
  const count = exe.readUInt16LE(pe + 6)
  for (let i = 0; i < count; i++) {
    const section = sections + 40 * i
    if (exe.toString("ascii", section, section + 5) !== ".rsrc") continue
    const root = exe.readUInt32LE(section + 20)
    const rva = exe.readUInt32LE(section + 12)
    const result = new Map()
    readTable(exe, root, root, root - rva, [], result)
    return result
  }
  throw new Error("missing PE resource section")
}

function readTable(exe, root, table, base, path, result) {
  const count = exe.readUInt16LE(table + 12) + exe.readUInt16LE(table + 14)
  for (let i = 0; i < count; i++) {
    const entry = table + 16 + 8 * i
    const ids = [...path, exe.readUInt32LE(entry)]
    const offset = exe.readUInt32LE(entry + 4)
    const next = root + (offset & 0x7fffffff)
    if (offset & 0x80000000) {
      readTable(exe, root, next, base, ids, result)
    } else {
      const start = base + exe.readUInt32LE(next)
      result.set(ids.join("/"), exe.subarray(start, start + exe.readUInt32LE(next + 4)))
    }
  }
}
