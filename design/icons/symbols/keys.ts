import { centered } from "../source/center.ts"
import type { Icon } from "../source/icon.ts"
import { primary } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc, flipped, mirrored } from "../source/shapes.ts"
import { headAt } from "./shared.ts"

const sign = (name: string, title: string, ...lines: ReadonlyArray<Corner>[]): Icon => ({
  name,
  title,
  outlined: (pen) => [primary("sign", ...lines.map((line) => pen.line(line)))]
})

const loop = [at(5.7, 8.4), at(5.7, 2, 1.85), at(2, 2, 1.85), at(2, 5.7, 1.85), at(8.4, 5.7)]
const loops = [loop, mirrored(loop), flipped(loop), mirrored(flipped(loop))]

const shiftArrow = [
  at(8, 1.7, 0.55),
  at(14.2, 8.2, 0.55),
  at(10.8, 8.2),
  at(10.8, 13.8, 0.55),
  at(5.2, 13.8, 0.55),
  at(5.2, 8.2),
  at(1.8, 8.2, 0.55)
]
const shift: Icon = {
  name: "key-shift",
  title: "Shift",
  outlined: (pen) => [primary("sign", pen.ring(shiftArrow))],
  filled: (pen) => [primary("sign", pen.solid(shiftArrow))]
}

export const keys: ReadonlyArray<Icon> = [
  sign("key-command", "Command", ...loops),
  sign("key-control", "Control", [at(3, 8.4), at(8, 3.4), at(13, 8.4)]),
  sign(
    "key-option",
    "Option",
    [at(1.8, 3.6), at(5.6, 3.6), at(10.6, 12.4), at(14.2, 12.4)],
    [at(9.4, 3.6), at(14.2, 3.6)]
  ),
  shift,
  sign(
    "key-escape",
    "Escape",
    arc(8.6, 8.6, 5.4, -112, 202),
    [at(8.6, 8.6), at(2.6, 2.6)],
    [at(2.4, 6.4), at(2.4, 2.4), at(6.4, 2.4)]
  ),
  centered(
    sign("key-tab", "Tab", [at(1.8, 8), at(11.4, 8)], headAt(11.6, 8, 90, 3.6), [
      at(14.2, 3.4),
      at(14.2, 12.6)
    ])
  )
]
