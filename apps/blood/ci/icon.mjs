import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { decodePng } from "./png.mjs"

const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]

export function verifyIcon(bytes) {
  if (
    bytes.length < 6 + 16 * sizes.length ||
    bytes.length > 4194304 ||
    bytes.readUInt32LE(0) !== 65536 ||
    bytes.readUInt16LE(4) !== sizes.length
  )
    throw new Error("Expected a complete preview icon")
  for (const [index, side] of sizes.entries()) {
    const entry = 6 + 16 * index
    const length = bytes.readUInt32LE(entry + 8)
    const start = bytes.readUInt32LE(entry + 12)
    const png = bytes.subarray(start, start + length)
    const { buffer, channels, stride } = decodePng(png, {
      width: side,
      height: side,
      name: "Preview.ico"
    })
    const middle = (stride + 4) * Math.floor(side / 2) + 4
    if (channels !== 4 || buffer[4] > 24 || buffer[middle] < 230)
      throw new Error("Expected a visible tile with transparent margins")
  }
}

export function buildWindowsPreview(binary, compile) {
  const cwd = mkdtempSync(join(dirname(binary), "icon-"))
  try {
    const options = { cwd, stdio: "inherit" }
    const source = fileURLToPath(new URL("./icon-win.c", import.meta.url))
    const bytes = readFileSync(new URL("../brand/Preview.ico", import.meta.url))
    verifyIcon(bytes)
    const artwork = join(cwd, "verified.ico")
    writeFileSync(artwork, bytes, { flag: "wx" })
    const fresh = join(cwd, "preview.exe")
    execFileSync(
      "cl.exe",
      [
        "/nologo",
        "/W4",
        "/WX",
        "/O2",
        "/std:c17",
        "/Fe:icon-win.exe",
        source,
        "user32.lib",
        "gdi32.lib"
      ],
      options
    )
    compile(fresh)
    execFileSync("editbin.exe", ["/NOLOGO", "/SUBSYSTEM:WINDOWS", fresh], options)
    execFileSync(join(cwd, "icon-win.exe"), [fresh, artwork], options)
    renameSync(fresh, binary)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
