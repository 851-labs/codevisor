import { pixelsAt } from "../../source/fit.ts"
import type { Drawings, Icon } from "../../source/icon.ts"
import {
  LARGE_FROM,
  MIDDLE_OF_CAPITALS,
  UNITS_PER_POINT_SIZE,
  drawn,
  drawnForPixels,
  pathText
} from "../../source/render.ts"
import type { DrawnLayer, Variant, Weight } from "../../source/render.ts"
import { icons } from "../../symbols/index.ts"
import type { Box, Drawing, Words } from "../page.ts"

export interface Look {
  readonly size: number
  readonly ink: string
  readonly weight?: Weight
  readonly variant?: Variant
}

export interface TextLook {
  readonly size: number
  readonly ink: string
  readonly weight?: Weight
  readonly align?: Words["align"]
}

export const byName = (name: string): Icon => {
  const icon = icons.find((i) => i.name === name)
  if (!icon) throw new Error(`There is no icon ${name}`)
  return icon
}

export const middleAbove = (size: number): number => size * MIDDLE_OF_CAPITALS

export const text = (value: string, x: number, y: number, look: TextLook): Words => ({
  kind: "words",
  text: value,
  x,
  y,
  size: look.size,
  weight: look.weight ?? "regular",
  ink: look.ink,
  align: look.align ?? "left"
})

export const box = (
  x: number,
  y: number,
  w: number,
  h: number,
  look: Pick<Box, "fill" | "line" | "r">
): Box => ({ kind: "box", x, y, w, h, ...look })

export const icon = (drawing: Icon | string, x: number, y: number, look: Look): Drawing[] => {
  const shown = typeof drawing === "string" ? byName(drawing) : drawing
  const k = look.size * UNITS_PER_POINT_SIZE
  const [variant, weight] = [look.variant ?? "outlined", look.weight ?? "regular"]
  const layers = drawn(drawingsFor(shown, variant, look.size), variant, weight)
  return placed(layers, { x: x - 8 * k, y: y - 8 * k, k, ink: look.ink })
}

const drawingsFor = (shown: Icon, variant: Variant, size: number): Drawings => {
  if (size < LARGE_FROM || !shown.large) return shown
  if (variant === "filled" && !shown.large.filled) return shown
  return shown.large
}

export const pixelIcon = (shown: Icon, x: number, y: number, look: Look): Drawing[] => {
  const half = pixelsAt(look.size) / 2
  const [variant, weight] = [look.variant ?? "outlined", look.weight ?? "regular"]
  const layers = drawnForPixels(shown, variant, weight, look.size)
  return placed(layers, { x: Math.round(x - half), y: Math.round(y - half), k: 1, ink: look.ink })
}

const placed = (layers: ReadonlyArray<DrawnLayer>, place: Omit<Drawing, "kind" | "d">): Drawing[] =>
  layers.map((layer) => ({ kind: "drawing", d: pathText(layer.commands), ...place }))

export const labeled = (
  name: string,
  value: string,
  x: number,
  y: number,
  look: TextLook & { readonly icon?: Partial<Look> }
): Array<Drawing | Words> => [
  ...icon(name, x, y - middleAbove(look.size), {
    size: look.size,
    ink: look.ink,
    ...(look.weight && { weight: look.weight }),
    ...look.icon
  }),
  text(value, x + look.size * 1.25, y, look)
]
