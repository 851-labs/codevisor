import type { Draw, Icon } from "./icon.ts"
import type { Layer } from "./pen.ts"
import { outline } from "./polygon.ts"
import type { Command, Point } from "./polygon.ts"
import { moved } from "./shapes.ts"

const MIDDLE = 8
const STEPS = 24

export const centered = (icon: Icon): Icon => {
  const shifted =
    (draw: Draw): Draw =>
    (pen) => {
      const ink = inkMiddle(icon.outlined(pen))
      return draw(pen).map((layer) => movedLayer(layer, MIDDLE - ink.x, MIDDLE - ink.y))
    }
  return {
    ...icon,
    outlined: shifted(icon.outlined),
    ...(icon.filled && { filled: shifted(icon.filled) })
  }
}

export const inkMiddle = (layers: ReadonlyArray<Layer>): Point => {
  const ink = layers.flatMap(({ shapes }) =>
    shapes.flatMap(({ corners }) => pointsAlong(outline(corners)))
  )
  return { x: middleOf(ink.map(({ x }) => x)), y: middleOf(ink.map(({ y }) => y)) }
}

const movedLayer = (layer: Layer, x: number, y: number): Layer => {
  if (layer.finish) throw new Error(`The layer "${layer.name}" is cut in place and can't move`)
  const shapes = layer.shapes.map((one) => ({ ...one, corners: moved(one.corners, x, y) }))
  return { ...layer, shapes }
}

const middleOf = (values: ReadonlyArray<number>): number =>
  (Math.min(...values) + Math.max(...values)) / 2

const pointsAlong = (commands: ReadonlyArray<Command>): Point[] => {
  const all: Point[] = []
  for (const { letter, points } of commands) {
    const from = all.at(-1)
    if (letter === "C" && from) all.push(...curvePoints(from, points))
    else all.push(...points)
  }
  return all
}

const curvePoints = (from: Point, [a, b, to]: ReadonlyArray<Point>): Point[] =>
  Array.from({ length: STEPS }, (_, i) => {
    const t = (i + 1) / STEPS
    const mix = (p: number, q: number, r: number, s: number): number =>
      (1 - t) ** 3 * p + 3 * (1 - t) ** 2 * t * q + 3 * (1 - t) * t ** 2 * r + t ** 3 * s
    return { x: mix(from.x, a!.x, b!.x, to!.x), y: mix(from.y, a!.y, b!.y, to!.y) }
  })
