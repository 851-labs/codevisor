import type { Icon } from "../../source/icon.ts"
import { penOf } from "../../source/pen.ts"
import { STROKES, WEIGHTS } from "../../source/render.ts"
import type { Variant, Weight } from "../../source/render.ts"
import { icons } from "../../symbols/index.ts"
import { iconAt, pixelIconAt, symbolAt, turn } from "../page.ts"
import type { Item } from "../page.ts"
import { box, icon, middleAbove, text } from "./draw.ts"
import type { Theme } from "./theme.ts"

export interface Part {
  readonly height: number
  readonly items: ReadonlyArray<Item>
}

const SIZES = [12, 14, 16, 20]
const filledIcons = icons.filter((i) => i.filled)

export const headed = (
  theme: Theme,
  title: string,
  x: number,
  y: number,
  part: (y: number) => Part
): Part => {
  const inner = part(y + 34)
  return {
    height: inner.height + 34 + 34,
    items: [
      text(title, x, y + 14, { size: 13, ink: theme.secondary, weight: "semibold" }),
      ...inner.items
    ]
  }
}

export const large = (theme: Theme, x: number, y: number, w: number): Part => {
  const cols = 8
  const [cw, ch] = [w / cols, 112]
  const items = icons.flatMap((i, n) => {
    const [cx, cy] = [x + (n % cols) * cw + cw / 2, y + Math.floor(n / cols) * ch + 42]
    return [
      ...iconAt(i, cx, cy, { size: 64, ink: theme.label }),
      text(i.title, cx, cy + 58, { size: 10.5, ink: theme.secondary, align: "center" })
    ]
  })
  return { height: Math.ceil(icons.length / cols) * ch, items }
}

export const largeUnnamed = (
  theme: Theme,
  x: number,
  y: number,
  w: number,
  look: { readonly variant: Variant; readonly weight: Weight }
): Part => {
  const cols = 11
  const [cw, ch] = [w / cols, 84]
  const all = look.variant === "filled" ? filledIcons : icons
  const items = all.flatMap((i, n) => {
    const [cx, cy] = [x + (n % cols) * cw + cw / 2, y + Math.floor(n / cols) * ch + 40]
    return iconAt(i, cx, cy, { size: 64, ink: theme.label, ...look })
  })
  return { height: Math.ceil(all.length / cols) * ch, items }
}

const ROOMY = 20

export const ladder = (theme: Theme, x: number, y: number, w: number): Part => {
  const items: Item[] = []
  let at = y
  const line = (
    all: ReadonlyArray<Icon>,
    size: number,
    weight: Weight,
    variant: Variant,
    label: string
  ): void => {
    const pitch = (w - 108) / (size < ROOMY ? 32 : 16)
    const base = at + size
    items.push(
      text(label, x, base, { size: 10.5, ink: theme.secondary }),
      text("Ag", x + 74, base, { size, ink: theme.label, weight })
    )
    all.forEach((i, n) =>
      items.push(
        ...iconAt(i, x + 118 + n * pitch, base - middleAbove(size), {
          size,
          ink: theme.label,
          weight,
          variant
        })
      )
    )
    at += size + 14
  }
  for (const weight of WEIGHTS) {
    for (const size of SIZES)
      for (const part of linesOf(icons, size))
        line(part, size, weight, "outlined", `${weight} ${size}`)
    at += 12
  }
  for (const size of SIZES)
    for (const part of linesOf(filledIcons, size))
      line(part, size, "regular", "filled", `filled ${size}`)
  return { height: at - y, items }
}

const linesOf = (all: ReadonlyArray<Icon>, size: number): ReadonlyArray<ReadonlyArray<Icon>> =>
  size < ROOMY ? [all] : [all.slice(0, 16), all.slice(16)]

export const beside = (theme: Theme, x: number, y: number, w: number): Part => {
  const cols = 4
  const [cw, ch] = [w / cols, 76]
  const items = icons.flatMap((i, n) => {
    const [left, top] = [x + (n % cols) * cw, y + Math.floor(n / cols) * ch]
    const small = WEIGHTS.flatMap((weight, k) => {
      const at = left + 118 + k * 36
      return [
        ...iconAt(i, at, top + 14, { size: 13, ink: theme.label, weight }),
        symbolAt(i.rival, at, top + 38, { size: 13, ink: theme.rival, weight })
      ]
    })
    return [
      ...iconAt(i, left + 22, top + 26, { size: 36, ink: theme.label }),
      symbolAt(i.rival, left + 72, top + 26, { size: 36, ink: theme.rival }),
      ...small
    ]
  })
  return { height: Math.ceil(icons.length / cols) * ch, items }
}

export const normalScreen = (theme: Theme, x: number, y: number, w: number): Part => {
  const zoom = 2
  const cols = 16
  const [pw, cell] = [Math.floor(w / zoom), Math.floor(w / zoom / cols)]
  const lines = [12, 14, 16].flatMap((size) =>
    [0, 1].flatMap((half) => (["ours", "rival"] as const).map((who) => ({ size, half, who })))
  )
  const height = 25
  const ph = lines.length * height
  const items = lines.flatMap(({ size, half, who }, row) =>
    icons.slice(half * cols, (half + 1) * cols).flatMap((i, n) => {
      const [cx, cy] = [n * cell + cell / 2, row * height + 12]
      if (who === "ours") return pixelIconAt(i, cx, cy, { size, ink: theme.label })
      return [symbolAt(i.rival, cx, cy, { size, ink: theme.rival })]
    })
  )
  const ground = box(0, 0, pw, ph, { fill: theme.surface })
  return {
    height: ph * zoom,
    items: [{ kind: "pixels", x, y, w: pw, h: ph, zoom, items: [ground, ...items] }]
  }
}

export const layers = (theme: Theme, x: number, y: number, w: number): Part => {
  const quiet = `${theme.label}66`
  const toned = icons.filter((i) =>
    i.outlined(penOf(STROKES.regular)).some((l) => l.tone === "secondary")
  )
  const pitch = w / 13
  const items = toned.flatMap((i, n) =>
    iconAt(i, x + (n % 13) * pitch + pitch / 2, y + 26 + Math.floor(n / 13) * 62, {
      size: 34,
      ink: theme.label,
      quiet
    })
  )
  const top = y + Math.ceil(toned.length / 13) * 62 + 22
  const slide = [0, 0.25, 0.5, 0.75, 1].map(
    (t) => (name: string, p: { x: number; y: number }) =>
      name === "panel" ? { x: 3 + (p.x - 3) * (1 - 0.72 * t), y: p.y } : p
  )
  const ring = [0, 1, -1, 0.5, 0].map(
    (t) => (name: string, p: { x: number; y: number }) =>
      name === "clapper"
        ? turn(t * 14, { x: 8, y: 6 })({ x: p.x + t * -2.4, y: p.y })
        : turn(t * 14, { x: 8, y: 1.7 })(p)
  )
  const frames = [
    ...slide.map((move) => ["sidebar", move] as const),
    ...ring.map((move) => ["bell", move] as const)
  ]
  frames.forEach(([name, move], n) =>
    items.push(
      ...icon(name, x + n * pitch * 1.3 + pitch / 2, top + 26, { size: 34, ink: theme.label, move })
    )
  )
  return { height: top - y + 56, items }
}
