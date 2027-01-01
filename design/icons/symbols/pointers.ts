import type { Icon } from "../source/icon.ts"
import { primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { hands } from "./hands.ts"
import { shape } from "./shared.ts"
import { REFUSED, cornerFree, marked } from "./states.ts"
import { FRAME, openTo, plainWindow } from "./windows.ts"

const arrow = (x: number, y: number, size: number): Corner[] => [
  at(x, y, size * 0.045),
  at(x + size, y + size * 0.4, size * 0.045),
  at(x + size * 0.53, y + size * 0.53, size * 0.04),
  at(x + size * 0.4, y + size, size * 0.045)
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

const computerUse: Icon = {
  name: "computer-use",
  title: "Computer use",
  outlined: (pen) => [
    primary("window", pen.line(openTo(7), FRAME)),
    secondary("pointer", pen.solid(arrow(8.9, 8.1, 6.1)))
  ],
  filled: marked(plainWindow, "computer-use", "Computer use", {
    name: "pointer",
    grownFrom: at(11, 10.6),
    draw: (pen) => pen.solid(arrow(9.1, 8.3, 6)),
    cutters: cornerFree({ left: 8.6, top: 7.8 })
  }).filled!
}

export const pointers: ReadonlyArray<Icon> = [
  pointer,
  marked(pointer, "pointer-off", "Stop controlling", REFUSED),
  click,
  computerUse,
  ...hands
]
