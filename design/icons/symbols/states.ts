import { cutWith, notchAround, slashAcross } from "../source/cut.ts"
import type { Cutter, Stage } from "../source/cut.ts"
import type { Draw, Drawings, Icon } from "../source/icon.ts"
import { primary } from "../source/pen.ts"
import type { Layer, Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Command, Point } from "../source/polygon.ts"
import { circle } from "../source/shapes.ts"
import { crossed } from "./shared.ts"

const CHANNEL = 0.95

interface Mark {
  readonly name: string
  readonly grownFrom: Point
  readonly draw: (pen: Pen) => Shape[]
  readonly cutters?: ((pen: Pen) => ReadonlyArray<Cutter>) | undefined
}

export const marked = (base: Icon, name: string, title: string, mark: Mark): Icon => ({
  name,
  title,
  ...inStage(base, mark, "after"),
  turnsFrom: { name: base.name, ...inStage(base, mark, "before") }
})

export const off = (base: Icon, title: string, mark = SLASH): Icon =>
  marked(base, `${base.name}-off`, title, mark)

const inStage = (base: Drawings, mark: Mark, stage: Stage): Drawings => {
  const withMark =
    (draw: Draw): Draw =>
    (pen) => [
      ...draw(pen).map((layer) => cutBy(mark, pen, stage, layer)),
      markLayer(pen, mark, stage)
    ]
  return {
    outlined: withMark(base.outlined),
    ...(base.filled && { filled: withMark(base.filled) })
  }
}

const cutBy = (mark: Mark, pen: Pen, stage: Stage, layer: Layer): Layer => {
  if (!mark.cutters) return layer
  const cut = cutWith(mark.cutters(pen), stage)
  return { ...layer, finish: (commands) => cut(layer.finish?.(commands) ?? commands) }
}

const markLayer = (pen: Pen, mark: Mark, stage: Stage): Layer => {
  const layer = primary(mark.name, mark.draw(pen))
  if (stage === "after") return layer
  return { ...layer, finish: (commands) => commands.map((c) => gatheredAt(c, mark.grownFrom)) }
}

const gatheredAt = (command: Command, place: Point): Command => ({
  ...command,
  points: command.points.map(() => place)
})

export const slash = (from: Point, to: Point): Mark => ({
  name: "slash",
  grownFrom: from,
  draw: (pen) => pen.line([from, to]),
  cutters: (pen) => slashAcross(from, to, pen.stroke / 2 + CHANNEL)
})

export const SLASH = slash(at(2.2, 2.2), at(13.8, 13.8))

const badge = (middle: Point, reach: number, draw: Mark["draw"]): Mark => ({
  name: "badge",
  grownFrom: middle,
  draw,
  cutters: (pen) => notchAround(middle, reach + pen.stroke / 2 + CHANNEL)
})

const LOW = { x: 12.5, y: 12.3 }

export const ADDED = badge(LOW, 2.2, (pen) => crossed(pen, LOW.x, LOW.y, 2.6))

export const UNKNOWN = badge(LOW, 2.5, (pen) => [
  ...pen.line([
    at(LOW.x - 1.7, 10.6),
    at(LOW.x - 1.7, 9, 1.6),
    at(LOW.x + 1.7, 9, 1.6),
    at(LOW.x + 1.7, 11.3, 1.5),
    at(LOW.x, 11.6, 0.8),
    at(LOW.x, 12.9)
  ]),
  ...pen.dot(LOW.x, 14.8, 0.75)
])

export const WARNED = badge(LOW, 2.2, (pen) => [
  ...pen.line([at(LOW.x, 9.2), at(LOW.x, 12.5)], { width: 1.15 }),
  ...pen.dot(LOW.x, 14.6, 0.8)
])

export const CHECKED = badge(LOW, 2.4, (pen) =>
  pen.line([at(9.9, 12.6), at(11.8, 14.5), at(15.2, 10.3)])
)

export const LOCKED = badge({ x: 12.2, y: 11.8 }, 2.7, (pen) => [
  ...pen.mass([at(9.6, 11.5, 0.7), at(14.8, 11.5, 0.7), at(14.8, 15.2, 0.9), at(9.6, 15.2, 0.9)]),
  ...pen.line([at(10.8, 11.7), at(10.8, 9.2, 1.4), at(13.6, 9.2, 1.4), at(13.6, 11.7)])
])

const LENS = { x: 11.4, y: 11.2 }

export const SEARCHED = badge(LENS, 2.9, (pen) => [
  ...pen.ring(circle(LENS.x, LENS.y, 2.2)),
  ...pen.line([at(13.1, 12.9), at(15, 14.8)], { width: 1.1 })
])

const HIGH = { x: 12.7, y: 3.3 }

export const UNREAD = badge(HIGH, 1.7, (pen) => pen.dot(HIGH.x, HIGH.y, 2.2))
