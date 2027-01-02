import { cutWith, notchInCorner, slashAcross } from "../source/cut.ts"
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
  readonly closes?: { readonly layer: string; readonly at: Point }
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
  const { closes } = mark
  const cut = cutWith(mark.cutters(pen), stage)
  const isClosed = closes?.layer === layer.name && stage === "after"
  return {
    ...layer,
    finish: (commands) => {
      const rest = cut(layer.finish?.(commands) ?? commands)
      return isClosed ? rest.map((c) => gatheredAt(c, closes.at)) : rest
    }
  }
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

interface Corner {
  readonly left: number
  readonly top?: number
  readonly bottom?: number
}

export const cornerFree =
  ({ left, top, bottom }: Corner, r = 1.4): NonNullable<Mark["cutters"]> =>
  (pen) =>
    notchInCorner({
      x: left - CHANNEL - pen.extra,
      y: top === undefined ? bottom! + CHANNEL + pen.extra : top - CHANNEL - pen.extra,
      toward: { x: 1, y: top === undefined ? -1 : 1 },
      r
    })

const badge = (middle: Point, corner: Corner, draw: Mark["draw"], r?: number): Mark => ({
  name: "badge",
  grownFrom: middle,
  draw,
  cutters: cornerFree(corner, r)
})

const LOW = { x: 12.5, y: 12.3 }

export const ADDED = badge(LOW, { left: 9.9, top: 9.7 }, (pen) => crossed(pen, LOW.x, LOW.y, 2.6))

export const UNKNOWN = badge(LOW, { left: 10.2, top: 8.45 }, (pen) => [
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

export const CHECKED = badge(LOW, { left: 9.5, top: 9.9 }, (pen) =>
  pen.line([at(9.9, 12.6), at(11.8, 14.5), at(15.2, 10.3)])
)

export const FAILED = badge(LOW, { left: 9.7, top: 9.9 }, (pen) =>
  [1, -1].flatMap((way) =>
    pen.line([at(LOW.x - 2, LOW.y + 0.3 - 2 * way), at(LOW.x + 2, LOW.y + 0.3 + 2 * way)])
  )
)
export const RUNNING = badge(
  LOW,
  { left: 10.3, top: 10.1 },
  (pen) => pen.dot(LOW.x, LOW.y, 2.2),
  2.2
)

const DENIED = { x: 13.1, y: 13.1, reach: 2.1 }
export const REFUSED: Mark = {
  name: "badge",
  grownFrom: DENIED,
  draw: (pen) =>
    [1, -1].flatMap((way) =>
      pen.line([
        at(DENIED.x - DENIED.reach, DENIED.y - DENIED.reach * way),
        at(DENIED.x + DENIED.reach, DENIED.y + DENIED.reach * way)
      ])
    )
}

const FINE = { width: 0.88 }
export const LOCKED = badge({ x: 12, y: 11.4 }, { left: 9.1, top: 7.4 }, (pen) => [
  ...pen.ring([at(9.6, 11, 0.7), at(14.6, 11, 0.7), at(14.6, 14.7, 0.7), at(9.6, 14.7, 0.7)], FINE),
  ...pen.line([at(10.7, 11), at(10.7, 8.5, 1.4), at(13.5, 8.5, 1.4), at(13.5, 11)], FINE)
])

const LENS = { x: 11.4, y: 11.2 }

export const SEARCHED = badge(LENS, { left: 8.65, top: 8.45 }, (pen) => [
  ...pen.ring(circle(LENS.x, LENS.y, 2.2)),
  ...pen.line([at(13.1, 12.9), at(15, 14.8)], { width: 1.1 })
])

const HIGH = { x: 12.7, y: 3.3 }

const SHOULDER = { x: 12.7, y: 3.4 }

export const ADDED_ABOVE = badge(SHOULDER, { left: 10, bottom: 6.1 }, (pen) =>
  crossed(pen, SHOULDER.x, SHOULDER.y, 2.8, 1.1)
)

export const UNREAD = badge(
  HIGH,
  { left: 10.5, bottom: 5.5 },
  (pen) => pen.dot(HIGH.x, HIGH.y, 2.2),
  2.2
)
