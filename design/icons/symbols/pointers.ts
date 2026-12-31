import { notchAround } from "../source/cut.ts"
import type { Icon } from "../source/icon.ts"
import { primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc } from "../source/shapes.ts"
import { headAt, shape } from "./shared.ts"
import { marked, off } from "./states.ts"
import { plainWindow } from "./windows.ts"

const arrow = (x: number, y: number, size: number): Corner[] => [
  at(x, y, size * 0.13),
  at(x + size, y + size * 0.4, size * 0.09),
  at(x + size * 0.53, y + size * 0.53, size * 0.06),
  at(x + size * 0.4, y + size, size * 0.09)
]

const pointer = shape("pointer", "Pointer", arrow(2, 2, 12.6))

const FLASHES = [180, 225, 270]
const TIP = { x: 5, y: 5 }
const flash = (pen: Pen, degrees: number): Shape[] => {
  const angle = degrees * (Math.PI / 180)
  const [x, y] = [Math.cos(angle), Math.sin(angle)]
  return pen.line([at(TIP.x + x * 2.3, TIP.y + y * 2.3), at(TIP.x + x * 4.2, TIP.y + y * 4.2)])
}

const click: Icon = {
  name: "click",
  title: "Click and control",
  outlined: (pen) => [
    primary("pointer", pen.ring(arrow(5.5, 5.5, 9))),
    secondary("flash", ...FLASHES.map((degrees) => flash(pen, degrees)))
  ],
  filled: (pen) => [
    primary("pointer", pen.solid(arrow(5.5, 5.5, 9))),
    secondary("flash", ...FLASHES.map((degrees) => flash(pen, degrees)))
  ]
}

const computerUse = marked(plainWindow, "computer-use", "Computer use", {
  name: "pointer",
  grownFrom: at(11, 10.6),
  draw: (pen) => pen.solid(arrow(9.1, 8.3, 6)),
  cutters: () => notchAround({ x: 11.8, y: 11.1 }, 4.2)
})

const hand = (top: number): Corner[] => [
  at(5.6, top, 1.5),
  at(8.6, top, 1.5),
  at(8.6, 8.6, 0.25),
  at(11.2, 8.6, 0.6),
  at(11.2, 10, 0.25),
  at(14, 10, 1.4),
  at(14, 14.4, 2.6),
  at(6.9, 14.4, 1.8),
  at(1.9, 10.6, 1.1),
  at(3.4, 9.1, 0.9),
  at(5.6, 11, 0.2)
]

const touching = (name: string, title: string, top: number, sign: (pen: Pen) => Shape[]): Icon => ({
  name,
  title,
  outlined: (pen) => [primary("hand", pen.ring(hand(top))), secondary("sign", sign(pen))],
  filled: (pen) => [primary("hand", pen.solid(hand(top))), secondary("sign", sign(pen))]
})

const wave = (r: number): Corner[] => arc(7.1, 6.9, r, 195, 345)
const tap = touching("tap", "Tap", 5.4, (pen) => pen.line(wave(3.7)))
const hold = touching("touch-and-hold", "Touch and hold", 5.4, (pen) => [
  ...pen.line(wave(3.4)),
  ...pen.line(wave(5.6))
])
const drag = touching("drag", "Drag", 5.4, (pen) => [
  ...pen.line([at(1.5, 2.6), at(12.7, 2.6)]),
  ...pen.line(headAt(1.1, 2.6, -90, 1.9)),
  ...pen.line(headAt(13.1, 2.6, 90, 1.9))
])

export const pointers: ReadonlyArray<Icon> = [
  pointer,
  off(pointer, "Stop controlling"),
  click,
  computerUse,
  tap,
  hold,
  drag
]
