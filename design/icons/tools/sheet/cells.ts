import type { Icon } from "../../source/icon.ts"
import { WEIGHTS } from "../../source/render.ts"
import type { Variant } from "../../source/render.ts"
import { appleSymbolFor } from "../../symbols/sf-symbols.ts"
import type { AppleSymbol, Item } from "../page.ts"
import { icon, middleAbove, pixelIcon, text } from "./draw.ts"
import type { Look } from "./draw.ts"
import type { Theme } from "./theme.ts"

const LARGE = 48
const SMALL = 12
const CELL = { alone: { w: 132, h: 112 }, compared: { w: 250, h: 132 } }
const NORMAL = { zoom: 3, pitch: 21, sizes: [12, 13] }

export interface Area {
  readonly theme: Theme
  readonly x: number
  readonly y: number
  readonly w: number
}

type DrawAt = (shown: Icon, x: number, y: number, look: Look) => ReadonlyArray<Item>

export interface Part {
  readonly height: number
  readonly items: ReadonlyArray<Item>
}

export const cells = (all: ReadonlyArray<Icon>, area: Area, compared: boolean): Part => {
  const { w, h } = compared ? CELL.compared : CELL.alone
  const columns = Math.floor(area.w / w)
  const items = all.flatMap((shown, n) => {
    const [x, y] = [area.x + (n % columns) * w, area.y + Math.floor(n / columns) * h]
    const ours = cell(shown, area.theme, x, y)
    return compared ? [...ours, ...appleCell(shown, area.theme, x, y)] : ours
  })
  return { height: Math.ceil(all.length / columns) * h, items }
}

const cell = (shown: Icon, theme: Theme, x: number, y: number): Item[] => {
  const base = y + 78
  const middle = base - middleAbove(SMALL)
  const large = variantsOf(shown).flatMap((variant, i) =>
    icon(shown, x + 32 + i * 62, y + 34, { size: LARGE, ink: theme.label, variant })
  )
  const small = smallLooks(shown).flatMap((look, i) =>
    icon(shown, x + 30 + i * 20, middle, { size: SMALL, ink: theme.label, ...look })
  )
  return [
    ...large,
    text("Ag", x + 4, base, { size: SMALL, ink: theme.label }),
    ...small,
    text(shown.name, x + 4, base + 17, { size: 9.5, ink: theme.secondary })
  ]
}

const appleCell = (shown: Icon, theme: Theme, x: number, y: number): Item[] => {
  const base = y + 112
  const middle = base - middleAbove(SMALL)
  const large = variantsOf(shown).flatMap((variant, i) =>
    apple(shown, x + 154 + i * 68, y + 34, { size: LARGE, ink: theme.rival, variant })
  )
  const small = smallLooks(shown).flatMap((look, i) =>
    apple(shown, x + 30 + i * 20, middle, { size: SMALL, ink: theme.rival, ...look })
  )
  return [...large, text("Ag", x + 4, base, { size: SMALL, ink: theme.rival }), ...small]
}

const variantsOf = (shown: Icon): Variant[] =>
  shown.filled ? ["outlined", "filled"] : ["outlined"]

const smallLooks = (shown: Icon) => [
  ...WEIGHTS.map((weight) => ({ weight, variant: "outlined" as const })),
  ...(shown.filled ? [{ weight: "regular" as const, variant: "filled" as const }] : [])
]

const apple = (shown: Icon, x: number, y: number, look: Look): AppleSymbol[] => {
  const name = appleSymbolFor(shown.name, look.variant ?? "outlined")
  if (!name) return []
  return [
    { kind: "symbol", name, x, y, size: look.size, weight: look.weight ?? "regular", ink: look.ink }
  ]
}

export const normalScreen = (all: ReadonlyArray<Icon>, area: Area, compared: boolean): Part => {
  const { zoom, pitch } = NORMAL
  const [w, columns] = [Math.floor(area.w / zoom), Math.floor(area.w / zoom / pitch)]
  const kinds: ReadonlyArray<DrawAt> = compared ? [pixelIcon, apple] : [pixelIcon]
  const rows = Array.from({ length: Math.ceil(all.length / columns) }, (_, i) =>
    all.slice(i * columns, (i + 1) * columns)
  ).flatMap((some) => NORMAL.sizes.flatMap((size) => kinds.map((draw) => ({ some, size, draw }))))
  const items = rows.flatMap(({ some, size, draw }, row) =>
    some.flatMap((shown, n) =>
      draw(shown, (n + 0.5) * pitch, (row + 0.5) * pitch, { size, ink: area.theme.label })
    )
  )
  const h = rows.length * pitch
  const ground: Item = { kind: "box", x: 0, y: 0, w, h, fill: area.theme.surface }
  return {
    height: h * zoom,
    items: [{ kind: "pixels", x: area.x, y: area.y, w, h, zoom, items: [ground, ...items] }]
  }
}
