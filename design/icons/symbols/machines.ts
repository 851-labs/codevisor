import type { Icon } from "../source/icon.ts"
import { REGULAR_STROKE, cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at, length, minus } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, arc, body, circle, lobes } from "../source/shapes.ts"
import { grow, shrink } from "../source/stroke.ts"
import { window } from "./shared.ts"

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

const RACK = { left: 1.3, top: 2.6, right: 14.7, bottom: 13.4 }
const UNIT = (RACK.bottom - RACK.top) / 3
const SEAMS = [RACK.top + UNIT, RACK.top + 2 * UNIT] as const
const LIGHTS = [0.5, 1.5, 2.5].map((units) => RACK.top + units * UNIT)
const rack = body(RACK, 2, 1.45)
const seams = (pen: Pen): Shape[] =>
  SEAMS.flatMap((y) => pen.line([at(RACK.left, y), at(RACK.right, y)], { width: 0.75 }))

const EDGE = REGULAR_STROKE / 2
const unitOf = (top: number, bottom: number, shoulder: number, foot: number): Corner[] =>
  body({ left: RACK.left - EDGE, top, right: RACK.right + EDGE, bottom }, shoulder, foot)
const solidUnits = [
  unitOf(RACK.top - EDGE, SEAMS[0] - 0.5, 2.2, 0.45),
  unitOf(SEAMS[0] + 0.5, SEAMS[1] - 0.5, 0.45, 0.45),
  unitOf(SEAMS[1] + 0.5, RACK.bottom + EDGE, 0.45, 1.9)
]

export const server: Icon = {
  name: "server",
  title: "Server",
  outlined: (pen) => [
    primary("rack", pen.ring(rack, { width: 0.95 })),
    secondary("seams", seams(pen)),
    secondary("lights", ...LIGHTS.map((y) => pen.dot(11.5, y, 0.76)))
  ],
  filled: (pen) => [
    primary(
      "rack",
      ...solidUnits.map((unit) => pen.mass(unit)),
      cut(LIGHTS.flatMap((y) => pen.plain(circle(11.5, y, 0.85))))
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
