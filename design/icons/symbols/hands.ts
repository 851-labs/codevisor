import { curve, via } from "../source/curve.ts"
import type { Icon } from "../source/icon.ts"
import { primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc } from "../source/shapes.ts"
import { headAt } from "./shared.ts"

const THIN = { width: 0.88 }
const FINGER = 2.3
const KNUCKLES = 7.7

const finger = (left: number, top: number, end: number): Corner[] => [
  at(left, KNUCKLES),
  at(left, top, FINGER / 2),
  at(left + FINGER, top, FINGER / 2),
  at(left + FINGER, end)
]

const palm = [
  ...finger(11.5, 4.2, 9).slice(0, -1),
  ...curve([
    via(13.8, 9.4, 90),
    via(8.9, 14.6, 180),
    via(4.6, 12.2, 236),
    via(2.2, 9.3, 226)
  ]).slice(1),
  at(1.1, 8.15, 0.95),
  at(2.6, 7, 0.95),
  at(4.6, 10),
  ...finger(4.6, 3.4, KNUCKLES).slice(1)
]

const FILLED_FINGERS = [
  { x: 5.15, top: 3.75 },
  { x: 7.75, top: 1.95 },
  { x: 10.35, top: 2.65 },
  { x: 12.95, top: 4.55 }
]
const filledPalm = [
  at(13.9, 8.4),
  ...curve([
    via(13.9, 9.6, 90),
    via(8.9, 15.1, 180),
    via(4.2, 12.6, 236),
    via(1.8, 9.7, 226)
  ]).slice(1),
  at(0.6, 8.2, 1.05),
  at(2.6, 6.6, 1.05),
  at(4.2, 8.4)
]

export const privacy: Icon = {
  name: "privacy",
  title: "Privacy",
  outlined: (pen) => [
    primary(
      "hand",
      pen.line(palm, THIN),
      pen.line(finger(6.9, 1.6, KNUCKLES), THIN),
      pen.line(finger(9.2, 2.3, KNUCKLES), THIN)
    )
  ],
  filled: (pen) => [
    primary(
      "hand",
      pen.mass(filledPalm),
      ...FILLED_FINGERS.map(({ x, top }) =>
        pen.line([at(x, top), at(x, 9.4)], { width: 1.7, start: 1 })
      )
    )
  ]
}

const pointing = (top: number): Corner[] => [
  at(7.6, 10.4),
  at(7.6, top, FINGER / 2),
  at(5.3, top, FINGER / 2),
  at(5.3, 11.4, 0.2),
  at(3.6, 9.4, 0.5),
  at(2, 10.7, 0.95),
  ...curve([via(3.3, 12.4, 52), via(5.5, 14.5, 32), via(7.6, 15, 0)]).slice(1, -1),
  ...curve([via(9.6, 15, 0), via(14, 11.2, -90)]).slice(1, -1),
  at(14, 9.6, 1.05),
  at(11.8, 9.6)
]
const curled = (left: number, top: number): Corner[] => [
  at(left, top),
  at(left + 2.15, top, 1.05),
  at(left + 2.15, top + 2.3)
]
const hand = (pen: Pen, top: number): Shape[] => [
  ...pen.line(pointing(top), THIN),
  ...pen.line(curled(7.6, 8), THIN),
  ...pen.line(curled(9.7, 8.8), THIN)
]
const filledHand = (pen: Pen, top: number): Shape[] =>
  pen.solid([
    ...pointing(top).slice(1, -1),
    at(11.85, 9.6, 0.2),
    at(11.85, 8.8, 1.05),
    at(9.75, 8.8, 0.2),
    at(9.75, 8, 1.05),
    at(7.6, 8)
  ])

const TIP = { x: 6.45, y: 6 }
const wave = (r: number): Corner[] => arc(TIP.x, TIP.y, r, 205, 335)

const touching = (name: string, title: string, top: number, sign: (pen: Pen) => Shape[]): Icon => ({
  name,
  title,
  outlined: (pen) => [primary("hand", hand(pen, top)), secondary("sign", sign(pen))],
  filled: (pen) => [primary("hand", filledHand(pen, top)), secondary("sign", sign(pen))]
})

const tap = touching("tap", "Tap", 4.6, (pen) => pen.line(wave(3.9), THIN))
const hold = touching("touch-and-hold", "Touch and hold", 5.4, (pen) => [
  ...pen.line(arc(TIP.x, TIP.y, 3.95, 146, 374), THIN)
])
const drag = touching("drag", "Drag", 5.4, (pen) => [
  ...pen.line([at(2, 2.4), at(12.8, 2.4)], THIN),
  ...pen.line(headAt(1.7, 2.4, -90, 1.7), THIN),
  ...pen.line(headAt(13.1, 2.4, 90, 1.7), THIN)
])

export const hands: ReadonlyArray<Icon> = [tap, hold, drag]
