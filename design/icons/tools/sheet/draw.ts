import type { Icon } from "../../source/icon.ts"
import type { Weight } from "../../source/render.ts"
import { icons } from "../../symbols/index.ts"
import { iconAt } from "../page.ts"
import type { Item, Look } from "../page.ts"

export const byName = (name: string): Icon => {
  const icon = icons.find((i) => i.name === name)
  if (!icon) throw new Error(`There is no icon ${name}`)
  return icon
}

export const middleAbove = (size: number): number => (size * 0.7046) / 2

export interface TextLook {
  readonly size: number
  readonly ink: string
  readonly weight?: Weight
  readonly align?: "left" | "center" | "right"
  readonly mono?: boolean
}

export const text = (value: string, x: number, y: number, look: TextLook): Item => ({
  kind: "text",
  text: value,
  x,
  y,
  size: look.size,
  weight: look.weight,
  fill: look.ink,
  align: look.align,
  mono: look.mono
})

export const box = (
  x: number,
  y: number,
  w: number,
  h: number,
  look: { fill?: string; line?: string; r?: number }
): Item => ({
  kind: "rect",
  x,
  y,
  w,
  h,
  r: look.r,
  fill: look.fill,
  line: look.line
})

export const icon = (name: string, x: number, y: number, look: Look): Item[] =>
  iconAt(byName(name), x, y, look)

export const labeled = (
  name: string,
  value: string,
  x: number,
  y: number,
  look: TextLook & { icon?: Partial<Look> }
): Item[] => [
  ...icon(name, x, y - middleAbove(look.size), {
    size: look.size,
    ink: look.ink,
    ...(look.weight && { weight: look.weight }),
    ...look.icon
  }),
  text(value, x + look.size * 1.25, y, look)
]
