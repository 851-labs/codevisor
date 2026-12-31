import { join } from "node:path"
import { parseArgs } from "node:util"

import type { Icon } from "../source/icon.ts"
import { icons } from "../symbols/index.ts"
import { paint } from "./page.ts"
import type { Item } from "./page.ts"
import { cells, normalScreen } from "./sheet/cells.ts"
import type { Part } from "./sheet/cells.ts"
import { box, byName, text } from "./sheet/draw.ts"
import { dark, light } from "./sheet/theme.ts"
import type { Theme } from "./sheet/theme.ts"
import { mockWindow } from "./sheet/window.ts"

const HALF = 1048
const EDGE = 24
const WINDOW = { w: HALF - 2 * EDGE, h: 620 }
const HEADING = 34

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "beside-sf-symbols": { type: "boolean", default: false }, out: { type: "string" } }
})

const pictures = join(import.meta.dirname, "../generated/pictures")
const chosen = positionals.length > 0 ? positionals.map(byName) : icons

const inBothThemes = async (name: string, half: (theme: Theme, x: number) => Part) => {
  const [day, night] = [half(light, 0), half(dark, HALF)]
  const grounds: Item[] = [light, dark].map((theme, i) =>
    box(i * HALF, 0, HALF, day.height, { fill: theme.surface })
  )
  const file = values.out ?? join(pictures, `${name}.png`)
  const items = [...grounds, ...day.items, ...night.items]
  await paint({ width: 2 * HALF, height: day.height, scale: 2, items }, file)
  console.log(file)
}

const table = (all: ReadonlyArray<Icon>, compared: boolean) => (theme: Theme, x: number) => {
  const area = { theme, x: x + EDGE, w: HALF - 2 * EDGE }
  const drawings = cells(all, { ...area, y: EDGE }, compared)
  const heading = EDGE + drawings.height + HEADING / 2
  const pixels = normalScreen(all, { ...area, y: heading + HEADING / 2 }, compared)
  const title = text("12 and 13 points on a normal screen, enlarged", area.x, heading, {
    size: 11,
    ink: theme.secondary,
    weight: "semibold"
  })
  return {
    height: heading + HEADING / 2 + pixels.height + EDGE,
    items: [...drawings.items, title, ...pixels.items]
  }
}

const window = (theme: Theme, x: number): Part => ({
  height: WINDOW.h + 2 * EDGE,
  items: mockWindow(theme, x + EDGE, EDGE, WINDOW.w, WINDOW.h)
})

if (values["beside-sf-symbols"]) {
  await inBothThemes("beside-sf-symbols", table(chosen, true))
} else {
  await inBothThemes("icons", table(chosen, false))
  if (positionals.length === 0) await inBothThemes("window", window)
}
