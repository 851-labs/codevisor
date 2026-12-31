import type { Icon } from "../icon.ts"
import type { Tone } from "../pen.ts"
import type { Command, Point } from "../polygon.ts"
import { GRID, drawnWith } from "../render.ts"
import type { Variant } from "../render.ts"

export interface Master {
  readonly name: string
  readonly icon: Icon
  readonly variant: Variant
  readonly layers: ReadonlyArray<MasterLayer>
}

export interface MasterLayer {
  readonly name: string
  readonly tone: Tone
  readonly weights: ReadonlyArray<ReadonlyArray<Command>>
}

export const masterOf = (icon: Icon, variant: Variant, strokes: ReadonlyArray<number>): Master => {
  const drawings = strokes.map((stroke) => drawnWith(icon, variant, stroke))
  const layers = drawings[0]!.map((layer, i) => ({
    name: layer.name,
    tone: layer.tone,
    weights: drawings.map((drawing) => drawing[i]!.commands)
  }))
  for (const layer of layers) assertSameCommands(icon, layer)
  return { name: variant === "filled" ? `${icon.name}.fill` : icon.name, icon, variant, layers }
}

export const mastersOf = (icons: ReadonlyArray<Icon>, strokes: ReadonlyArray<number>): Master[] =>
  icons.flatMap((icon) => {
    const outlined = masterOf(icon, "outlined", strokes)
    return icon.filled ? [outlined, masterOf(icon, "filled", strokes)] : [outlined]
  })

export const lettersOf = (commands: ReadonlyArray<Command>): string =>
  commands.map((c) => c.letter).join("")
export const pointsOf = (commands: ReadonlyArray<Command>): Point[] =>
  commands.flatMap((c) => c.points)

export const MIDDLE_OF_CAPITALS = 0.7046 / 2

export const besideText = (p: Point, unit: number, pointSize: number): Point => ({
  x: p.x * unit,
  y: (p.y - GRID / 2) * unit - MIDDLE_OF_CAPITALS * pointSize
})

export const numberText = (value: number, digits: number): string =>
  String(Number(value.toFixed(digits)) + 0)

const assertSameCommands = (icon: Icon, layer: MasterLayer): void => {
  const [first, ...rest] = layer.weights.map(lettersOf)
  if (rest.some((letters) => letters !== first))
    throw new Error(`${icon.name}, ${layer.name}: the weights differ in their commands`)
}
