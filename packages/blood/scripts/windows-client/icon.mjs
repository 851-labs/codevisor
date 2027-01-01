import { readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

const root = join(import.meta.dirname, "../../../..")
const sharp = createRequire(join(root, "apps/server/package.json"))("sharp")
const artwork = join(root, "apps/macos/Codevisor/Resources/AppIcon.icon/Assets/icon-v2.svg")
const mark = readFileSync(artwork, "utf8").match(/<g [\s\S]*<\/g>/)[0]
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
const largestSmallSize = 24

const draw = (size) => {
  const markScale = size > largestSmallSize ? 1.08 : 1.18
  const center = 512 * (1 - markScale)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
    <defs><linearGradient id="tile" x2="0" y2="1">
      <stop stop-color="#2b2b2d"/><stop offset="1" stop-color="#0b0b0c"/>
    </linearGradient></defs>
    <rect x="20" y="20" width="984" height="984" rx="220" fill="url(#tile)"/>
    <g transform="translate(${center} ${center}) scale(${markScale})">${mark}</g>
  </svg>`
  return sharp(Buffer.from(svg), { density: 288 }).resize(size).png({ compressionLevel: 9 }).toBuffer()
}

const pictures = await Promise.all(sizes.map(draw))
const directory = Buffer.alloc(6 + 16 * sizes.length)
directory.writeUInt16LE(1, 2)
directory.writeUInt16LE(sizes.length, 4)
let offset = directory.length
for (const [index, size] of sizes.entries()) {
  const entry = 6 + index * 16
  directory[entry] = size & 255
  directory[entry + 1] = size & 255
  directory.writeUInt16LE(1, entry + 4)
  directory.writeUInt16LE(32, entry + 6)
  directory.writeUInt32LE(pictures[index].length, entry + 8)
  directory.writeUInt32LE(offset, entry + 12)
  offset += pictures[index].length
}
writeFileSync(
  join(root, "apps/client/installed/windows/Codevisor.ico"),
  Buffer.concat([directory, ...pictures])
)
