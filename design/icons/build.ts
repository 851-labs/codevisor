import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { bloodTable } from "./source/exports/blood.ts"
import { font } from "./source/exports/font.ts"
import { svg } from "./source/exports/svg.ts"
import { symbolSets } from "./source/exports/symbolset.ts"
import { WEIGHTS } from "./source/render.ts"
import { icons } from "./symbols/index.ts"

const generated = join(import.meta.dirname, "generated")

const write = async (path: string, content: string | Uint8Array): Promise<void> => {
  const file = join(generated, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
}

await rm(generated, { recursive: true, force: true })
await write("codevisor_icons.c", bloodTable(icons))
await write("CodevisorIcons.ttf", font(icons))

for (const icon of icons) {
  for (const weight of WEIGHTS) {
    await write(`svg/${weight}/${icon.name}.svg`, svg(icon, "outlined", weight))
    if (icon.filled) await write(`svg/${weight}/${icon.name}.fill.svg`, svg(icon, "filled", weight))
  }
}

const catalog = "CodevisorIcons.xcassets"
await write(
  `${catalog}/Contents.json`,
  `${JSON.stringify({ info: { author: "xcode", version: 1 } }, null, 2)}\n`
)
for (const set of symbolSets(icons)) {
  await write(`${catalog}/${set.name}.symbolset/${set.name}.svg`, set.svg)
  await write(`${catalog}/${set.name}.symbolset/Contents.json`, set.contents)
}
