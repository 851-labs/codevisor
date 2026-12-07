import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

import { CODEVISOR_ICON_SIZES } from "@codevisor/cloud-realtime"

const iconsDir = path.resolve(import.meta.dirname, "../assets/icons")
const outputFile = path.resolve(import.meta.dirname, "../src/generated/brand-icons.json")

const icons = Object.fromEntries(
  CODEVISOR_ICON_SIZES.map((size) => [
    String(size),
    readFileSync(path.join(iconsDir, `codevisor-${size}.png`)).toString("base64")
  ])
)

mkdirSync(path.dirname(outputFile), { recursive: true })
writeFileSync(outputFile, `${JSON.stringify(icons)}\n`)
