import { paintPage } from "./page.ts"
import type { Item } from "./page.ts"
import { box, icon, text } from "./sheet/draw.ts"
import {
  beside,
  headed,
  ladder,
  large,
  largeUnnamed,
  layers,
  normalScreen
} from "./sheet/tables.ts"
import type { Part } from "./sheet/tables.ts"
import { dark, light } from "./sheet/theme.ts"
import type { Theme } from "./sheet/theme.ts"
import { mockWindow } from "./sheet/window.ts"

const [, , painter, out] = process.argv
const HALF = 1000
const EDGE = 40
const HEAD = 176
const WINDOW = 620

const LARGE = [
  { title: "64 points, medium", look: { variant: "outlined", weight: "medium" } },
  { title: "64 points, semibold", look: { variant: "outlined", weight: "semibold" } },
  { title: "64 points, filled, regular", look: { variant: "filled", weight: "regular" } },
  { title: "64 points, filled, medium", look: { variant: "filled", weight: "medium" } },
  { title: "64 points, filled, semibold", look: { variant: "filled", weight: "semibold" } }
] as const

const RULES = [
  "Shoulders and feet: bodies are round at the top (3.4) and firm at the bottom (1.9), like the Codevisor mark and mascot.",
  "One eye: the part that is alive is a solid dot. It is the gear’s hub, the current commit, the server’s light, the bot’s eye.",
  "Channels: parts never touch by accident. When filled, a shape falls into tiles with one unit between them.",
  "Soft square ends: strokes are cut straight with a small radius, like the letters beside them. Strokes are as wide as the letters’ stems.",
  "Equal size: circle 13.1, square 11.9, wide 14.9 × 11.3, tall 10.9 × 13.7 on a grid of 16. The grid is 16 points at 13 point text."
]

const half = (theme: Theme, x: number): Part => {
  const [left, w] = [x + EDGE, HALF - 2 * EDGE]
  const items: Item[] = []
  let y = HEAD
  const add = (part: Part): void => {
    items.push(...part.items)
    y += part.height
  }
  add({ height: WINDOW + 40, items: mockWindow(theme, left, y, w, WINDOW) })
  add(headed(theme, "64 points, regular", left, y, (at) => large(theme, left, at, w)))
  for (const { title, look } of LARGE)
    add(headed(theme, title, left, y, (at) => largeUnnamed(theme, left, at, w, look)))
  add(
    headed(theme, "12, 14, 16 and 20 points in every weight", left, y, (at) =>
      ladder(theme, left, at, w)
    )
  )
  add(
    headed(theme, "Beside SF Symbols (blue) at the same size and weight", left, y, (at) =>
      beside(theme, left, at, w)
    )
  )
  add(
    headed(
      theme,
      "A normal screen, 12, 14 and 16 points, enlarged. SF Symbols in blue",
      left,
      y,
      (at) => normalScreen(theme, left, at, w)
    )
  )
  add(
    headed(theme, "A quiet tone for secondary layers, and layers that move", left, y, (at) =>
      layers(theme, left, at, w)
    )
  )
  return { height: y, items }
}

const [day, night] = [half(light, 0), half(dark, HALF)]
const height = Math.max(day.height, night.height)
const head = [
  ...icon("bot", EDGE + 26, 62, { size: 50, ink: light.label, variant: "filled" }),
  text("Codevisor Icons", EDGE + 68, 60, { size: 30, ink: light.label, weight: "semibold" }),
  text("Round one: 32 icons, outlined and filled, three weights, one source.", EDGE + 68, 86, {
    size: 14,
    ink: light.secondary
  }),
  ...RULES.map((rule, i) => text(rule, HALF + EDGE, 44 + i * 23, { size: 13.5, ink: dark.body }))
]
const items = [
  box(0, 0, HALF, height, { fill: light.surface }),
  box(HALF, 0, HALF, height, { fill: dark.surface }),
  ...head,
  ...day.items,
  ...night.items
]
await paintPage(painter!, { width: 2 * HALF, height, scale: 2, items }, out!)
