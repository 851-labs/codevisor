import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { stageRuntime } from "./windows-runtime.mjs"

for (const [arch, target] of [["x64", 0x8664], ["arm64", 0xaa64]]) {
  test(`stage only the ${arch} release runtime for the portable client`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "client-runtime-"))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const image = Buffer.alloc(128)
    image.writeUInt32LE(64, 60)
    image.writeUInt32LE(0x4550, 64)
    image.writeUInt16LE(target, 68)
    writeFileSync(join(dir, "Codevisor.exe"), image)
    writeFileSync(join(dir, "screen_channel.dll"), image)
    assert.throws(() => stageRuntime(dir), /VCToolsRedistDir/)
    const folder = join(dir, arch, "Microsoft.VC143.CRT")
    mkdirSync(folder, { recursive: true })
    const runtime = join(folder, "vcruntime140.dll")
    writeFileSync(runtime, image)
    stageRuntime(dir, dir)
    assert.deepEqual(readFileSync(join(dir, "vcruntime140.dll")), image)
    image.writeUInt16LE(0x14c, 68)
    writeFileSync(runtime, image)
    assert.throws(() => stageRuntime(dir, dir), /runtime/)
    writeFileSync(join(dir, "screen_channel.dll"), image)
    assert.throws(() => stageRuntime(dir, dir), /architectures/)
  })
}
