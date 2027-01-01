import { centered } from "../source/center.ts"
import type { Icon } from "../source/icon.ts"
import { REGULAR_STROKE, cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import {
  EASE,
  angleAt,
  arc,
  circle,
  flipped,
  meeting,
  mirrored,
  rotated
} from "../source/shapes.ts"
import { DETAIL, crossed } from "./shared.ts"

interface Writing {
  readonly stroke: number
  readonly corner: number
  readonly ends: number
  readonly slim: number
  readonly gap: number
}

const THIN: Writing = { stroke: 1.05, corner: 2.4, ends: 7.25, slim: 0.92, gap: 0.9 }

const sheet = { left: 1.7, top: 2.9, right: 13.1, bottom: 14.3 }
const openSheet = ({ corner, ends }: Writing): Corner[] => [
  at(ends, sheet.top),
  at(sheet.left, sheet.top, corner),
  at(sheet.left, sheet.bottom, corner * 0.8),
  at(sheet.right, sheet.bottom, corner * 0.8),
  at(sheet.right, 16 - ends)
]
const writingPencil = (pen: Pen, { slim, gap }: Writing): Shape[] => {
  const [end, lead, tip] = [-0.9, 7.4, 10.1]
  const shaft = [
    at(8 - slim, end, 0.45),
    at(8 + slim, end, 0.45),
    ...(gap > 0
      ? [at(8 + slim, lead - gap, 0.15), at(8 - slim, lead - gap, 0.15)]
      : [at(8 + slim, lead), at(8, tip, 0.25), at(8 - slim, lead)])
  ]
  const point = [at(8 - slim, lead, 0.15), at(8 + slim, lead, 0.15), at(8, tip, 0.25)]
  return [shaft, ...(gap > 0 ? [point] : [])].flatMap((part) => pen.mass(rotated(part, 45)))
}
const notched = [
  at(1.15, 2.35, 2.4, EASE),
  at(11.1, 2.35, 0.5),
  at(5.9, 7.55, 0.5),
  at(5.2, 10.8, 0.5),
  at(8.45, 10.1, 0.5),
  at(13.65, 4.9, 0.5),
  at(13.65, 14.85, 2, EASE),
  at(1.15, 14.85, 2, EASE)
]

export const newChat = centered({
  name: "new-chat",
  title: "New chat",
  outlined: (pen) => [
    primary("sheet", pen.line(openSheet(THIN), { width: THIN.stroke })),
    secondary("pencil", writingPencil(pen, THIN))
  ],
  filled: (pen) => [
    primary("sheet", pen.mass(notched)),
    secondary("pencil", writingPencil(pen, THIN))
  ]
})

const LENS = { width: 1.05 }
const lens: Icon = {
  name: "search",
  title: "Search",
  outlined: (pen) => [
    primary("lens", pen.ring(circle(6.9, 6.9, 5.15), LENS)),
    secondary("handle", pen.line([at(10.6, 10.6), at(14.25, 14.25)], { width: 1.25 }))
  ]
}
export const search = centered(lens)

const TEETH = 8
const TIP = { far: 6.2, half: 9.5 }
const ROOT = { far: 4.8, half: 15.5 }

const gear: Corner[] = Array.from({ length: TEETH }, (_, i) => (i * 360) / TEETH - 90).flatMap(
  (middle) =>
    [
      { far: ROOT.far, angle: middle - ROOT.half },
      { far: TIP.far, angle: middle - TIP.half },
      { far: TIP.far, angle: middle + TIP.half },
      { far: ROOT.far, angle: middle + ROOT.half }
    ].map(({ far, angle }) =>
      at(
        8 + far * Math.cos((angle * Math.PI) / 180),
        8 + far * Math.sin((angle * Math.PI) / 180),
        0.6
      )
    )
)

export const settings: Icon = {
  name: "settings",
  title: "Settings",
  outlined: (pen) => [
    primary("gear", pen.ring(gear, { width: 0.94 })),
    secondary("eye", pen.dot(8, 8, 1.4))
  ],
  filled: (pen) => [primary("gear", pen.solid(gear), cut(pen.plain(circle(8, 8, 3))))]
}

const BALL = 5.9
const MERIDIAN = { x: 4.7, y: 0, r: 7.45 }
const meridian = arc(8 - MERIDIAN.x, 8, MERIDIAN.r, -51, 51)
const FINE = { width: 0.71 }

const CHANNEL = 0.5
const EDGE = BALL + REGULAR_STROKE / 2

const middleTile = (): Corner[] => {
  const [right, left] = [
    { x: 8 - MERIDIAN.x, y: 8, r: MERIDIAN.r - CHANNEL },
    { x: 8 + MERIDIAN.x, y: 8, r: MERIDIAN.r - CHANNEL }
  ]
  const pole = meeting(right, left)
  const base = 8 - CHANNEL
  const low = (Math.asin(CHANNEL / right.r) * 180) / Math.PI
  return [
    ...arc(left.x, left.y, left.r, 180 + low, angleAt(left, pole)),
    ...arc(right.x, right.y, right.r, angleAt(right, pole), 360 - low).slice(1)
  ].map((p, i, all) => (i === 0 || i === all.length - 1 ? { ...p, y: base } : p))
}

const sideTile = (): Corner[] => {
  const ball = { x: 8, y: 8, r: EDGE }
  const line = { x: 8 - MERIDIAN.x, y: 8, r: MERIDIAN.r + CHANNEL }
  const pole = meeting(line, ball)
  const [low, lowest] = [
    (Math.asin(CHANNEL / line.r) * 180) / Math.PI,
    (Math.asin(CHANNEL / EDGE) * 180) / Math.PI
  ]
  return [
    ...arc(8, 8, EDGE, angleAt(ball, pole), 360 - lowest),
    ...arc(line.x, line.y, line.r, 360 - low, angleAt(line, pole)).slice(0, -1)
  ]
}

export const web: Icon = {
  name: "web",
  title: "Web page",
  outlined: (pen) => [
    secondary(
      "lines",
      pen.line(meridian, FINE),
      pen.line(mirrored(meridian), FINE),
      pen.line([at(2, 8), at(14, 8)], FINE)
    ),
    primary("ball", pen.ring(circle(8, 8, BALL), { width: 0.94 }))
  ],
  filled: (pen) => {
    const upper = [middleTile(), sideTile(), mirrored(sideTile())]
    return [primary("ball", ...[...upper, ...upper.map(flipped)].map((t) => pen.plain(t)))]
  }
}

const zoom = (name: string, title: string, sign: (pen: Pen) => Shape[]): Icon =>
  centered({
    name,
    title,
    outlined: (pen) => [...lens.outlined(pen), secondary("sign", sign(pen))]
  })
const minus = (pen: Pen): Shape[] => pen.line([at(4.6, 6.9), at(9.2, 6.9)], { width: DETAIL })

export const navigation: ReadonlyArray<Icon> = [
  newChat,
  search,
  zoom("zoom-in", "Zoom in", (pen) => crossed(pen, 6.9, 6.9, 2.3, DETAIL)),
  zoom("zoom-out", "Zoom out", minus),
  zoom("zoom-reset", "Actual size", (pen) =>
    pen.line([at(5.6, 5.4), at(7.1, 4.5), at(7.1, 9.4)], { width: DETAIL })
  ),
  settings,
  web
]
