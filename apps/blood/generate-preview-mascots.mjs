import { writeFileSync } from "node:fs"

import * as library from "../../packages/bot-mascot/dist/index.js"
import { drawing, renderMascot } from "./mascots.mjs"

const lines = ["namespace codevisor"]
for (const [name, color, hat] of [
  ["SUNBEAM", "sunny", "sailor"],
  ["NIGHTJAR", "lilac", "wizard"]
]) {
  const design = drawing({ color, hat }, library)
  for (const [kind, side] of [
    ["FIGURE", 80],
    ["PORTRAIT", 88],
    ["CHOICE", 36],
    ["BADGE", 18]
  ]) {
    const pixels = await renderMascot(library, design, side, kind !== "FIGURE")
    lines.push(`const ${name}_${kind}: str = "${pixels}"`)
  }
}
writeFileSync(new URL("./preview_mascots.blood", import.meta.url), lines.join("\n\n") + "\n")
