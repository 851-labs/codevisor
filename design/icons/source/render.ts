import { fitted } from "./fit.ts"
import type { Icon } from "./icon.ts"
import { REGULAR_STROKE, penOf } from "./pen.ts"
import type { Layer, Tone } from "./pen.ts"
import { outline } from "./polygon.ts"
import type { Command } from "./polygon.ts"

export const STROKES = { regular: REGULAR_STROKE, medium: 1.36, semibold: 1.58 } as const
export type Weight = keyof typeof STROKES
export const WEIGHTS: ReadonlyArray<Weight> = ["regular", "medium", "semibold"]
export type Variant = "outlined" | "filled"

export const GRID = 16
export const UNITS_PER_POINT_SIZE = 1 / 13
export const MIDDLE_OF_CAPITALS = 0.7046 / 2

export interface DrawnLayer {
  readonly name: string
  readonly tone: Tone
  readonly commands: ReadonlyArray<Command>
}

export const drawn = (icon: Icon, variant: Variant, weight: Weight): DrawnLayer[] =>
  drawnWith(icon, variant, STROKES[weight])

export const drawnWith = (icon: Icon, variant: Variant, stroke: number): DrawnLayer[] =>
  layersOf(icon, variant, stroke).map(drawnLayer)

export const drawnForPixels = (
  icon: Icon,
  variant: Variant,
  weight: Weight,
  size: number
): DrawnLayer[] => {
  const stroke = STROKES[weight]
  return fitted(layersOf(icon, variant, stroke), size, stroke).map(drawnLayer)
}

const layersOf = (icon: Icon, variant: Variant, stroke: number): Layer[] => {
  const draw = variant === "filled" ? (icon.filled ?? icon.outlined) : icon.outlined
  return draw(penOf(stroke))
}

const drawnLayer = (layer: Layer): DrawnLayer => ({
  name: layer.name,
  tone: layer.tone,
  commands: layer.shapes.flatMap((s) => outline(s.corners))
})

export const pathText = (commands: ReadonlyArray<Command>, digits = 3): string =>
  commands
    .map((c) =>
      [c.letter, ...c.points.flatMap((p) => [short(p.x, digits), short(p.y, digits)])].join(" ")
    )
    .join(" ")

const short = (value: number, digits: number): string => String(Number(value.toFixed(digits)))
