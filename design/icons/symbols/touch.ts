import type { Icon } from "../source/icon.ts"
import { primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { arc, circle } from "../source/shapes.ts"
import { headAt } from "./shared.ts"

const QUARTERS = [45, 135, 225, 315]
const tap: Icon = {
  name: "tap",
  title: "Tap",
  outlined: (pen) => [
    primary("finger", pen.dot(8, 8, 2.1)),
    secondary(
      "ring",
      ...QUARTERS.map((middle) => pen.line(arc(8, 8, 5.6, middle - 27, middle + 27)))
    )
  ]
}

const twoFingerTap: Icon = {
  name: "two-finger-tap",
  title: "Tap with two fingers",
  outlined: (pen) => [
    primary("fingers", pen.dot(5.4, 8, 1.75), pen.dot(10.6, 8, 1.75)),
    secondary("ring", pen.line(arc(5.4, 8, 4.3, 106, 254)), pen.line(arc(10.6, 8, 4.3, -74, 74)))
  ]
}

const hold: Icon = {
  name: "touch-and-hold",
  title: "Touch and hold",
  outlined: (pen) => [
    primary("finger", pen.dot(8, 8, 2.6)),
    secondary("ring", pen.ring(circle(8, 8, 6)))
  ]
}

const drag: Icon = {
  name: "drag",
  title: "Drag",
  outlined: (pen) => [
    primary("finger", pen.dot(3.7, 8, 2.3)),
    secondary("arrow", pen.line([at(7.9, 8), at(14, 8)]), pen.line(headAt(14.4, 8, 90, 3.4)))
  ]
}

const upAndDown = (pen: Pen): Shape[] => [
  ...pen.line([at(8, 2.4), at(8, 13.6)]),
  ...pen.line(headAt(8, 1.9, 0, 2.4)),
  ...pen.line(headAt(8, 14.1, 180, 2.4))
]
const twoFingerScroll: Icon = {
  name: "two-finger-scroll",
  title: "Scroll with two fingers",
  outlined: (pen) => [
    primary("fingers", pen.dot(2.9, 8, 1.75), pen.dot(13.1, 8, 1.75)),
    secondary("arrow", upAndDown(pen))
  ]
}

export const touch: ReadonlyArray<Icon> = [tap, twoFingerTap, hold, drag, twoFingerScroll]
