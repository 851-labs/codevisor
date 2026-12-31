import { fitted } from "./fit.ts"
import type { Drawings } from "./icon.ts"
import { REGULAR_STROKE, penOf } from "./pen.ts"
import type { Layer, Tone } from "./pen.ts"
import { outline } from "./polygon.ts"
import type { Command } from "./polygon.ts"

export const STROKES = { regular: REGULAR_STROKE, medium: 1.36, semibold: 1.58 } as const
export type Weight = keyof typeof STROKES
export const WEIGHTS: ReadonlyArray<Weight> = ["regular", "medium", "semibold"]
export type Variant = "outlined" | "filled"
export const LARGE_FROM = 20

export const GRID = 16
export const UNITS_PER_POINT_SIZE = 1 / 13
export const MIDDLE_OF_CAPITALS = 0.7046 / 2

export interface DrawnLayer {
  readonly name: string
  readonly tone: Tone
  readonly cut: boolean
  readonly commands: ReadonlyArray<Command>
}

export const drawn = (icon: Drawings, variant: Variant, weight: Weight): DrawnLayer[] =>
  drawnWith(icon, variant, STROKES[weight])

export const drawnWith = (icon: Drawings, variant: Variant, stroke: number): DrawnLayer[] => {
  const draw = variant === "filled" ? (icon.filled ?? icon.outlined) : icon.outlined
  return draw(penOf(stroke)).map(drawnLayer)
}

export const drawnForPixels = (
  icon: Drawings,
  variant: Variant,
  weight: Weight,
  size: number
): DrawnLayer[] => fitted(drawn(icon, variant, weight), size, STROKES[weight])

const drawnLayer = ({ name, tone, shapes, finish }: Layer): DrawnLayer => {
  const commands = shapes.flatMap((shape) => outline(shape.corners))
  return { name, tone, cut: finish !== undefined, commands: finish?.(commands) ?? commands }
}

export const pathText = (commands: ReadonlyArray<Command>, digits = 3): string =>
  commands
    .map((c) =>
      [c.letter, ...c.points.flatMap((p) => [short(p.x, digits), short(p.y, digits)])].join(" ")
    )
    .join(" ")

const short = (value: number, digits: number): string => String(Number(value.toFixed(digits)))
