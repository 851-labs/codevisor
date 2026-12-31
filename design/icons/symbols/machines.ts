import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at, length, minus } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc, body, circle, lobes } from "../source/shapes.ts"
import { grow, shrink } from "../source/stroke.ts"
import { window } from "./shared.ts"

const prompt = (pen: Pen): Shape[] => [
  ...pen.line([at(4.1, 5.8), at(6.4, 8), at(4.1, 10.2)]),
  ...pen.line([at(8.3, 10.3), at(11.6, 10.3)])
]

export const terminal: Icon = {
  name: "terminal",
  title: "Terminal",
  rival: "terminal",
  filledRival: "terminal.fill",
  outlined: (pen) => [primary("window", pen.ring(window)), secondary("prompt", prompt(pen))],
  filled: (pen) => [primary("window", pen.solid(window), cut(prompt(pen)))]
}

const screen = body({ left: 2.2, top: 2.9, right: 13.8, bottom: 10.6 }, 2.5, 1.3)
const deck = [at(0.6, 13.1), at(15.4, 13.1)]

export const laptop: Icon = {
  name: "laptop",
  title: "This computer",
  rival: "macbook",
  filledRival: "laptopcomputer",
  outlined: (pen) => [primary("screen", pen.ring(screen)), secondary("deck", pen.line(deck))],
  filled: (pen) => [primary("screen", pen.solid(screen)), secondary("deck", pen.line(deck))]
}

const cloudShape = lobes([
  { x: 4.6, y: 9.7, r: 3.1, hollow: 1.2 },
  { x: 8.3, y: 7.2, r: 4, hollow: 1.2 },
  { x: 11.7, y: 10, r: 2.8 }
])

export const cloud: Icon = {
  name: "cloud",
  title: "Cloud",
  rival: "cloud",
  filledRival: "cloud.fill",
  outlined: (pen) => [primary("cloud", pen.ring(cloudShape))],
  filled: (pen) => [primary("cloud", pen.solid(cloudShape))]
}

const upperRack = body({ left: 1.9, top: 2.4, right: 14.1, bottom: 6.8 }, 2.2, 1.2)
const lowerRack = body({ left: 1.9, top: 9.2, right: 14.1, bottom: 13.6 }, 1.2, 2.2)
const LIGHTS = [4.6, 11.4]

export const server: Icon = {
  name: "server",
  title: "Server",
  rival: "server.rack",
  outlined: (pen) => [
    primary("racks", pen.ring(upperRack), pen.ring(lowerRack)),
    secondary("lights", ...LIGHTS.map((y) => pen.dot(4.9, y, 0.9)))
  ],
  filled: (pen) => [
    primary(
      "racks",
      pen.solid(upperRack),
      pen.solid(lowerRack),
      cut(LIGHTS.flatMap((y) => pen.plain(circle(4.9, y, 1.05))))
    )
  ]
}

const base = body({ left: 2, top: 5.1, right: 10.9, bottom: 14 }, 1.8, 1.8)
const KNOB = 1.72
const UPPER = { x: 6.45, y: 3.05 }
const RIGHT = { x: 12.95, y: 9.55 }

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
  const around = grow(base, pen.stroke / 2)
  const knob = KNOB + pen.stroke / 2
  return pen.plain(pieceAround(around, knob, Math.sqrt(knob ** 2 - (around[0]!.y - UPPER.y) ** 2)))
}
const pieceInside = (pen: Pen): Shape[] =>
  pen.plain(
    pieceAround(shrink(base, pen.stroke / 2), KNOB - pen.stroke / 2, 0.62 - pen.extra * 0.9)
  )

export const plugin: Icon = {
  name: "plugin",
  title: "Plugin",
  rival: "puzzlepiece.extension",
  filledRival: "puzzlepiece.extension.fill",
  outlined: (pen) => [primary("piece", pieceOutside(pen), cut(pieceInside(pen)))],
  filled: (pen) => [primary("piece", pieceOutside(pen))]
}
