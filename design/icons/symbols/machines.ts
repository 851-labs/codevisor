import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at, length, minus } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, arc, body, circle, lobes } from "../source/shapes.ts"
import { grow, shrink } from "../source/stroke.ts"
import { DETAIL, window } from "./shared.ts"

const PROMPT = { width: 0.92 }
const prompt = (pen: Pen): Shape[] => [
  ...pen.line([at(4.3, 5.9), at(6.5, 8), at(4.3, 10.1)], PROMPT),
  ...pen.line([at(8.3, 10.2), at(11.5, 10.2)], PROMPT)
]

export const terminal: Icon = {
  name: "terminal",
  title: "Terminal",
  outlined: (pen) => [
    primary("window", pen.ring(window, { width: 0.98 })),
    secondary("prompt", prompt(pen))
  ],
  filled: (pen) => [primary("window", pen.solid(window), cut(prompt(pen)))]
}

const LID_BOTTOM = 11.8
const lid = [
  at(1.9, LID_BOTTOM),
  at(1.9, 3.6, 1.3, EASE),
  at(14.1, 3.6, 1.3, EASE),
  at(14.1, LID_BOTTOM)
]
const lidGlass = [...lid.slice(0, 3), at(14.1, LID_BOTTOM)]
const deck = (pen: Pen): Shape[] => pen.line([at(0.1, 12.4), at(15.9, 12.4)], { width: 1.35 })

export const laptop: Icon = {
  name: "laptop",
  title: "This computer",
  outlined: (pen) => [primary("lid", pen.line(lid)), secondary("deck", deck(pen))],
  shade: { percent: 25, draw: (pen) => pen.plain(lidGlass) },
  filled: (pen) => [primary("lid", pen.solid(lid)), secondary("deck", deck(pen))]
}

const cloudShape = lobes([
  { x: 4.6, y: 9.7, r: 3.1, hollow: 1.2 },
  { x: 8.3, y: 7.2, r: 4, hollow: 1.2 },
  { x: 11.7, y: 10, r: 2.8 }
])

export const cloud: Icon = {
  name: "cloud",
  title: "Cloud",
  outlined: (pen) => [primary("cloud", pen.ring(cloudShape))],
  filled: (pen) => [primary("cloud", pen.solid(cloudShape))]
}

const upperRack = body({ left: 2.3, top: 2.4, right: 13.7, bottom: 6.8 }, 1.65, 0.9)
const lowerRack = body({ left: 2.3, top: 9.2, right: 13.7, bottom: 13.6 }, 0.9, 1.65)
const RACK = { width: 0.95 }
const LIGHTS = [4.6, 11.4]
const drives = (pen: Pen): Shape[] =>
  LIGHTS.flatMap((y) => pen.line([at(8.4, y), at(11, y)], { width: DETAIL }))

export const server: Icon = {
  name: "server",
  title: "Server",
  outlined: (pen) => [
    primary("racks", pen.ring(upperRack, RACK), pen.ring(lowerRack, RACK)),
    secondary("lights", ...LIGHTS.map((y) => pen.dot(5, y, 0.74))),
    secondary("drives", drives(pen))
  ],
  filled: (pen) => [
    primary(
      "racks",
      pen.solid(upperRack),
      pen.solid(lowerRack),
      cut(LIGHTS.flatMap((y) => pen.plain(circle(5, y, 1))))
    )
  ]
}

const base = body({ left: 2, top: 5.4, right: 10.6, bottom: 14 }, 1.35, 1.35)
const KNOB = 1.9
const PIECE = 0.96
const UPPER = { x: 6.3, y: 3.15 }
const RIGHT = { x: 12.85, y: 9.7 }

const degrees = (radians: number): number => (radians * 180) / Math.PI

const pieceAround = (around: ReadonlyArray<Corner>, knob: number, neck: number): Corner[] => {
  const [topLeft, topRight, bottomRight, bottomLeft] = around
  const open = degrees(Math.asin(neck / knob))
  const [top, side] = [topLeft!.y, topRight!.x]
  return withoutRepeats([
    topLeft!,
    at(UPPER.x - neck, top),
    ...arc(UPPER.x, UPPER.y, knob, 90 + open, 450 - open, 4),
    at(UPPER.x + neck, top),
    topRight!,
    at(side, RIGHT.y - neck),
    ...arc(RIGHT.x, RIGHT.y, knob, 180 + open, 540 - open, 4),
    at(side, RIGHT.y + neck),
    bottomRight!,
    bottomLeft!
  ])
}

const withoutRepeats = (corners: ReadonlyArray<Corner>): Corner[] =>
  corners.filter((p, i) => length(minus(p, corners.at(i - 1)!)) > 1e-6)

const pieceOutside = (pen: Pen): Shape[] => {
  const around = grow(base, (pen.stroke * PIECE) / 2)
  const knob = KNOB + (pen.stroke * PIECE) / 2
  return pen.plain(pieceAround(around, knob, Math.sqrt(knob ** 2 - (around[0]!.y - UPPER.y) ** 2)))
}
const pieceInside = (pen: Pen): Shape[] =>
  pen.plain(
    pieceAround(
      shrink(base, (pen.stroke * PIECE) / 2),
      KNOB - (pen.stroke * PIECE) / 2,
      0.85 - pen.extra * 0.9
    )
  )

export const plugin: Icon = {
  name: "plugin",
  title: "Plugin",
  outlined: (pen) => [primary("piece", pieceOutside(pen), cut(pieceInside(pen)))],
  filled: (pen) => [primary("piece", pieceOutside(pen))]
}

export const machines: ReadonlyArray<Icon> = [terminal, laptop, cloud, server, plugin]
