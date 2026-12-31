import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner, Point } from "../source/polygon.ts"
import { EASE, body, rotated } from "../source/shapes.ts"

export const DETAIL = 0.88

export const window = body({ left: 1.1, top: 2.9, right: 14.9, bottom: 13.1 }, 3.1, 1.9)

export const tile = body({ left: 2.6, top: 2.6, right: 13.4, bottom: 13.4 }, 3.4, 1.9)

export const page: Corner[] = [
  at(3.1, 1.7, 3, EASE),
  at(8.9, 1.7, 1.2),
  at(12.9, 5.7, 1.2),
  at(12.9, 14.3, 1.9, EASE),
  at(3.1, 14.3, 1.9, EASE)
]

export const crossed = (pen: Pen, x: number, y: number, reach: number): Shape[] => {
  const h = pen.stroke / 2
  const end = h * 0.62
  return pen.plain([
    at(x - h, y - reach, end),
    at(x + h, y - reach, end),
    at(x + h, y - h),
    at(x + reach, y - h, end),
    at(x + reach, y + h, end),
    at(x + h, y + h),
    at(x + h, y + reach, end),
    at(x - h, y + reach, end),
    at(x - h, y + h),
    at(x - reach, y + h, end),
    at(x - reach, y - h, end),
    at(x - h, y - h)
  ])
}

export interface Arrow {
  readonly x: number
  readonly tip: number
  readonly end: number
  readonly reach: number
}

export const arrowUp = (pen: Pen, { x, tip, end, reach }: Arrow): Shape[] => {
  const h = pen.stroke / 2
  const slant = h * Math.SQRT2
  const lean = h * Math.SQRT1_2
  const soft = h * 0.62
  const inside = tip + slant + h
  return pen.plain([
    at(x, tip - slant, h * 0.86),
    at(x + reach + lean, tip + reach - lean, soft),
    at(x + reach - lean, tip + reach + lean, soft),
    at(x + h, inside),
    at(x + h, end, soft),
    at(x - h, end, soft),
    at(x - h, inside),
    at(x - reach + lean, tip + reach + lean, soft),
    at(x - reach - lean, tip + reach - lean, soft)
  ])
}

export const turned = (shapes: ReadonlyArray<Shape>, degrees: number, around?: Point): Shape[] =>
  shapes.map((shape) => ({ ...shape, corners: rotated(shape.corners, degrees, around) }))

export const headAt = (x: number, y: number, degrees: number, reach: number): Corner[] =>
  rotated([at(x - reach, y + reach), at(x, y), at(x + reach, y + reach)], degrees, { x, y })

export const holding = (
  name: string,
  title: string,
  frame: ReadonlyArray<Corner>,
  sign: (pen: Pen) => Shape[]
): Icon => ({
  name,
  title,
  outlined: (pen) => [primary("frame", pen.ring(frame)), secondary("sign", sign(pen))],
  filled: (pen) => [primary("frame", pen.solid(frame), cut(sign(pen)))]
})

export const shape = (name: string, title: string, corners: ReadonlyArray<Corner>): Icon => ({
  name,
  title,
  outlined: (pen) => [primary("shape", pen.ring(corners))],
  filled: (pen) => [primary("shape", pen.solid(corners))]
})

export const exclamation = (pen: Pen, x: number, top: number): Shape[] => [
  ...pen.line([at(x, top), at(x, top + 3.7)], { width: 1.1 }),
  ...pen.dot(x, top + 6, 0.8)
]

export const question = (pen: Pen, x: number, top: number): Shape[] => [
  ...pen.line([
    at(x - 1.75, top + 1.7),
    at(x - 1.75, top, 1.6),
    at(x + 1.75, top, 1.6),
    at(x + 1.75, top + 2.7, 1.5),
    at(x, top + 2.9, 0.8),
    at(x, top + 4.2)
  ]),
  ...pen.dot(x, top + 6.3, 0.8)
]
