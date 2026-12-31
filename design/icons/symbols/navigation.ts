import type { Icon } from "../source/icon.ts"
import { REGULAR_STROKE, cut, primary, secondary } from "../source/pen.ts"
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
import { DETAIL, window } from "./shared.ts"

const panel = [at(3, 4.8, 1.2), at(6, 4.8, 0.6), at(6, 11.2, 0.6), at(3, 11.2, 0.7)]

export const sidebar: Icon = {
  name: "sidebar",
  title: "Sidebar",
  outlined: (pen) => [secondary("panel", pen.plain(panel)), primary("window", pen.ring(window))],
  filled: (pen) => [primary("window", pen.solid(window), cut(pen.plain(panel)))]
}

const pencil = moved(
  rotated(
    [
      at(6.95, -0.6, 0.5),
      at(9.05, -0.6, 0.5),
      at(9.05, 7.6, 0.5),
      at(8.35, 9.7, 0.3),
      at(7.65, 9.7, 0.3),
      at(6.95, 7.6, 0.5)
    ],
    45
  ),
  0.3,
  -0.6
)

const bubble = [
  at(2.2, 2.6, 3.4, EASE),
  at(13.4, 2.6),
  at(13.4, 12.8, 2.8, EASE),
  at(5.2, 12.8, 1.2),
  at(2.2, 15, 0.9)
]

const openBubble = (): Corner[] => {
  const [topLeft, topRight, ...rest] = grow(bubble, REGULAR_STROKE / 2)
  const [, , lowSide, lowTip, highTip, highSide] = grow(pencil, 1)
  return [
    topLeft!,
    at(highSide!.x + highSide!.y - topLeft!.y, topLeft!.y, 0.9),
    highSide!,
    highTip!,
    lowTip!,
    lowSide!,
    at(topRight!.x, lowSide!.x + lowSide!.y - topRight!.x, 0.9),
    ...rest
  ]
}

export const newChat: Icon = {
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
}

export const search: Icon = {
  name: "search",
  title: "Search",
  outlined: (pen) => [
    primary("lens", pen.ring(circle(7, 7, 4.9))),
    secondary("handle", pen.line([at(10.6, 10.6), at(14.1, 14.1)], { width: 1.12 }))
  ]
}

const TEETH = 8
const TIP = { far: 6.35, half: 9.5 }
const ROOT = { far: 4.75, half: 15.5 }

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
        0.8
      )
    )
)

export const settings: Icon = {
  name: "settings",
  title: "Settings",
  outlined: (pen) => [primary("gear", pen.ring(gear)), secondary("eye", pen.dot(8, 8, 1.7))],
  filled: (pen) => [primary("gear", pen.solid(gear), cut(pen.plain(circle(8, 8, 2))))]
}

const BALL = 6
const MERIDIAN = { x: 5.03, y: 0, r: 7.83 }
const meridian = arc(8 - MERIDIAN.x, 8, MERIDIAN.r, -50, 50)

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
      pen.line(meridian, { width: DETAIL }),
      pen.line(mirrored(meridian), { width: DETAIL }),
      pen.line([at(2, 8), at(14, 8)], { width: DETAIL })
    ),
    primary("ball", pen.ring(circle(8, 8, BALL)))
  ],
  filled: (pen) => {
    const upper = [middleTile(), sideTile(), mirrored(sideTile())]
    return [primary("ball", ...[...upper, ...upper.map(flipped)].map((t) => pen.plain(t)))]
  }
}

const chevron = (name: string, title: string, degrees: number): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary(
      "chevron",
      pen.line(rotated([at(5.8, 3.4), at(10.3, 8), at(5.8, 12.6)], degrees, { x: 8, y: 8 }))
    )
  ]
})

export const forward = chevron("forward", "Forward", 0)
export const back = chevron("back", "Back", 180)
export const unfold = chevron("unfold", "Show what is inside", 90)
export const fold = chevron("fold", "Hide what is inside", -90)
