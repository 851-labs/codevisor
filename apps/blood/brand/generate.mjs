import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const sharp = createRequire(join(process.cwd(), "apps/server/package.json"))("sharp")
const root = fileURLToPath(new URL(".", import.meta.url))
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]

async function render(source, size) {
  return sharp(source).resize(size).png({ compressionLevel: 9 }).toBuffer()
}

async function apple(source) {
  const iconset = mkdtempSync(join(tmpdir(), "blood-icon-"))
  try {
    const path = join(iconset, "Preview.iconset")
    mkdirSync(path)
    for (const size of [16, 32, 128, 256, 512]) {
      for (const density of [1, 2]) {
        const suffix = density === 2 ? "@2x" : ""
        writeFileSync(
          join(path, `icon_${size}x${size}${suffix}.png`),
          await render(source, size * density)
        )
      }
    }
    execFileSync("/usr/bin/iconutil", [
      "--convert",
      "icns",
      "--output",
      join(root, "Preview.icns"),
      path
    ])
  } finally {
    rmSync(iconset, { recursive: true, force: true })
  }
}

async function windows(source) {
  const directory = Buffer.alloc(6 + 16 * sizes.length)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(sizes.length, 4)
  const entries = [directory]
  let offset = directory.length
  for (const [index, size] of sizes.entries()) {
    const icon = await render(source, size)
    const base = 6 + index * 16
    directory[base] = size & 255
    directory[base + 1] = size & 255
    directory.writeUInt16LE(1, base + 4)
    directory.writeUInt16LE(32, base + 6)
    directory.writeUInt32LE(icon.length, base + 8)
    directory.writeUInt32LE(offset, base + 12)
    entries.push(icon)
    offset += icon.length
  }
  writeFileSync(join(root, "Preview.ico"), Buffer.concat(entries))
}

if (process.platform !== "darwin") throw new Error("Regenerate both app icons on macOS.")
const master = await sharp(join(root, "Preview.svg")).png().toBuffer()
await apple(master)
await windows(master)
