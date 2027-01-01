import { alignedContours } from "../align.ts"
import { commandsOf, contoursOf } from "../contour.ts"
import type { Drawings, Icon, Shade } from "../icon.ts"
import { secondary } from "../pen.ts"
import type { Pen, Tone } from "../pen.ts"
import type { Command, Point } from "../polygon.ts"
import { GRID, MIDDLE_OF_CAPITALS, drawnWith } from "../render.ts"
import type { Variant } from "../render.ts"

export interface Master {
  readonly name: string
  readonly title: string
  readonly layers: ReadonlyArray<MasterLayer>
}

export interface MasterLayer {
  readonly name: string
  readonly tone: Tone
  readonly percent?: number
  readonly weights: ReadonlyArray<ReadonlyArray<Command>>
}

export const mastersOf = (icons: ReadonlyArray<Icon>, strokes: ReadonlyArray<number>): Master[] =>
  icons.flatMap((icon) => [
    ...bothVariants(icon, { drawings: icon, beside: icon.turnsFrom, ending: "" }, strokes),
    ...(icon.large ? bothVariants(icon, { drawings: icon.large, ending: ".large" }, strokes) : [])
  ])

export const beginningsOf = (
  icons: ReadonlyArray<Icon>,
  strokes: ReadonlyArray<number>
): Master[] =>
  icons.flatMap((icon) =>
    icon.turnsFrom
      ? bothVariants(icon, { drawings: icon.turnsFrom, beside: icon, ending: ".from" }, strokes)
      : []
  )

export const shadedOf = (icons: ReadonlyArray<Icon>, strokes: ReadonlyArray<number>): Master[] =>
  icons.flatMap((icon) => (icon.shade ? [withShade(icon, icon.shade, strokes)] : []))

const withShade = (icon: Icon, shade: Shade, strokes: ReadonlyArray<number>): Master => {
  const under = { outlined: (pen: Pen) => [secondary("shade", shade.draw(pen))] }
  const below = masterOf(icon, { drawings: under, ending: ".shaded" }, "outlined", strokes)
  const above = masterOf(icon, { drawings: icon, ending: ".shaded" }, "outlined", strokes)
  const shaded = below.layers.map((layer) => ({ ...layer, percent: shade.percent }))
  const inked = above.layers.filter((layer) => layer.weights[0]!.length > 0)
  return { ...above, layers: [...shaded, ...inked] }
}

interface Part {
  readonly drawings: Drawings
  readonly beside?: Drawings | undefined
  readonly ending: string
}

const bothVariants = (icon: Icon, part: Part, strokes: ReadonlyArray<number>): Master[] => {
  const outlined = masterOf(icon, part, "outlined", strokes)
  if (!part.drawings.filled) return [outlined]
  return [outlined, masterOf(icon, part, "filled", strokes)]
}

const masterOf = (
  icon: Icon,
  { drawings, beside, ending }: Part,
  variant: Variant,
  strokes: ReadonlyArray<number>
): Master => {
  const name = `${icon.name}${variant === "filled" ? ".fill" : ""}${ending}`
  const weights = strokes.map((stroke) => drawnWith(drawings, variant, stroke))
  const others = beside && strokes.map((stroke) => drawnWith(beside, variant, stroke))
  const layers = weights[0]!.map(({ name: layer, tone, cut }, i) => {
    const same = weights.map((drawing) => drawing[i]!.commands)
    const other = others?.map((drawing) => drawing[i]!.commands)
    return { name: layer, tone, weights: cut && other ? aligned(same, other) : same }
  })
  for (const layer of layers) assertSameCommands(name, layer)
  return { name, title: icon.title, layers }
}

const aligned = (
  weights: ReadonlyArray<ReadonlyArray<Command>>,
  others: ReadonlyArray<ReadonlyArray<Command>>
): ReadonlyArray<ReadonlyArray<Command>> => {
  const contours = weights.flatMap((weight, i) => [contoursOf(weight), contoursOf(others[i]!)])
  if (new Set(contours.map((all) => all.length)).size > 1) return weights
  const done = contours[0]!.map((_, i) =>
    alignedContours(
      contours.map((all) => all[i]!),
      2
    )
  )
  return weights.map((_, i) => done.flatMap((contour) => commandsOf(contour[i * 2]!)))
}

export const lettersOf = (commands: ReadonlyArray<Command>): string =>
  commands.map((c) => c.letter).join("")
export const pointsOf = (commands: ReadonlyArray<Command>): Point[] =>
  commands.flatMap((c) => c.points)

export const besideText = (p: Point, unit: number, pointSize: number): Point => ({
  x: p.x * unit,
  y: (p.y - GRID / 2) * unit - MIDDLE_OF_CAPITALS * pointSize
})

export const numberText = (value: number, digits: number): string =>
  String(Number(value.toFixed(digits)) + 0)

const assertSameCommands = (name: string, layer: MasterLayer): void => {
  const [first, ...rest] = layer.weights.map(lettersOf)
  if (rest.some((letters) => letters !== first))
    throw new Error(`${name}, ${layer.name}: the weights differ in their commands`)
}
