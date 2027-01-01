import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { fileCatalog, fileTable, readAssociations, readFileSigns } from "./logos/files.ts"
import { harnessCatalog, harnessTable, readHarnesses } from "./logos/harnesses.ts"
import { bloodCatalog, bloodTable } from "./source/exports/blood.ts"
import { font } from "./source/exports/font.ts"
import { mastersOf } from "./source/exports/master.ts"
import { svg } from "./source/exports/svg.ts"
import { symbolSets } from "./source/exports/symbolset.ts"
import { STROKES, WEIGHTS } from "./source/render.ts"
import { icons } from "./symbols/index.ts"

const generated = join(import.meta.dirname, "generated")
const blood = join(import.meta.dirname, "../../packages/blood")

const write = async (path: string, content: string | Uint8Array): Promise<void> => {
  const file = join(generated, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
}

await rm(generated, { recursive: true, force: true })
await writeFile(join(blood, "codevisor_icons/generated/codevisor_icons.c"), bloodTable(icons))
await writeFile(join(blood, "codevisor_icons/generated/catalog.blood"), bloodCatalog(icons))

const logos = await readHarnesses()
await writeFile(join(blood, "harness_logos/generated/harness_logos.c"), harnessTable(logos))
await writeFile(join(blood, "harness_logos/generated/catalog.blood"), harnessCatalog(logos))

const [signs, associations] = [await readFileSigns(), await readAssociations()]
await writeFile(join(blood, "file_icons/generated/file_icons.c"), fileTable(signs))
await writeFile(join(blood, "file_icons/generated/catalog.blood"), fileCatalog(signs, associations))

const { file, codes } = font(icons)
await write("CodevisorIcons.ttf", file)
await write("CodevisorIcons.json", `${JSON.stringify(codes, null, 2)}\n`)

const strokes = WEIGHTS.map((weight) => STROKES[weight])
for (const master of mastersOf(icons, strokes)) {
  for (const [i, weight] of WEIGHTS.entries())
    await write(`svg/${weight}/${master.name}.svg`, svg(master, i))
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
