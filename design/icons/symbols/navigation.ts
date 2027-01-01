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
  moved,
  rotated
} from "../source/shapes.ts"
import { grow } from "../source/stroke.ts"
import { DETAIL, crossed } from "./shared.ts"

const pencil = moved(
  rotated(
    [
      at(7.15, -0.6, 0.36),
      at(8.85, -0.6, 0.36),
      at(8.85, 7.6, 0.36),
      at(8.3, 9.6, 0.25),
      at(7.7, 9.6, 0.25),
      at(7.15, 7.6, 0.36)
    ],
    45
  ),
  0.3,
  -0.6
)

const bubble = [
  at(2.2, 2.6, 2.6, EASE),
  at(13.4, 2.6),
  at(13.4, 12.8, 2.15, EASE),
  at(5.2, 12.8, 0.9),
  at(2.2, 15, 0.55)
]

const openBubble = (): Corner[] => {
  const [topLeft, topRight, ...rest] = grow(bubble, REGULAR_STROKE / 2)
  const [, , lowSide, lowTip, highTip, highSide] = grow(pencil, 1)
  return [
    topLeft!,
    at(highSide!.x + highSide!.y - topLeft!.y, topLeft!.y, 0.7),
    highSide!,
    highTip!,
    lowTip!,
    lowSide!,
    at(topRight!.x, lowSide!.x + lowSide!.y - topRight!.x, 0.7),
    ...rest
  ]
}

export const newChat = centered({
  name: "new-chat",
  title: "New chat",
  outlined: (pen) => [
    primary(
      "bubble",
      pen.line([at(8.6, 2.6), bubble[0]!, bubble[4]!, bubble[3]!, bubble[2]!, at(13.4, 7)])
    ),
    secondary("pencil", pen.plain(pencil))
  ],
  filled: (pen) => [
    primary("bubble", pen.mass(openBubble())),
    secondary("pencil", pen.plain(pencil))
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
  filled: (pen) => [primary("gear", pen.solid(gear), cut(pen.plain(circle(8, 8, 1.8))))]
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
