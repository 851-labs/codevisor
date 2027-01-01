import ClipperLib from "clipper-lib"

import type { Point } from "../geometry/math.js"
import { FINE } from "./shapes.js"
import type { Region } from "./shapes.js"
import { length } from "./steady.js"

export type Ring = Point[]
export const WIDE = 2000

export const toPath = (ring: ReadonlyArray<Point>): ClipperLib.Path =>
  ring.map(([x, y]) => ({ X: Math.round(x * FINE), Y: Math.round(y * FINE) }))
export const oriented = (path: ClipperLib.Path): ClipperLib.Path =>
  ClipperLib.Clipper.Orientation(path) ? path : path.toReversed()
export const ringOf = (path: ClipperLib.Path): Ring => path.map(({ X, Y }) => [X / FINE, Y / FINE])

export const slim = (region: Region, loose: number): Region =>
  region
    .map((path) => toPath(slimRing(ringOf(path), loose)))
    .filter(
      (path) =>
        path.length > 2 && Math.abs(ClipperLib.Clipper.Area(path)) > loose * loose * FINE * FINE
    )

const slimRing = (ring: Ring, loose: number): Ring => {
  if (ring.length < 4) return ring
  const first = ring.reduce((best, p, i) => (p[0] < ring[best]![0] ? i : best), 0)
  const turned = [...ring.slice(first), ...ring.slice(0, first)]
  const other = turned.reduce(
    (best, p, i) => (gap(p, turned[0]!) > gap(turned[best]!, turned[0]!) ? i : best),
    0
  )
  return [
    ...slimLine(turned.slice(0, other + 1), loose).slice(0, -1),
    ...slimLine([...turned.slice(other), turned[0]!], loose).slice(0, -1)
  ]
}
export const gap = (a: Point, b: Point): number => length(a[0] - b[0], a[1] - b[1])

const slimLine = (line: Ring, loose: number): Ring => {
  if (line.length < 3) return line
  const [a, b] = [line[0]!, line.at(-1)!]
  const offs = line.map((p) => offLine(p, a, b))
  const worst = offs.indexOf(Math.max(...offs))
  if (offs[worst]! <= loose) return [a, b]
  return [
    ...slimLine(line.slice(0, worst + 1), loose).slice(0, -1),
    ...slimLine(line.slice(worst), loose)
  ]
}
const offLine = (p: Point, a: Point, b: Point): number => {
  const [x, y] = [b[0] - a[0], b[1] - a[1]]
  const square = x * x + y * y
  const t = square ? Math.min(1, Math.max(0, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / square)) : 0
  return gap(p, [a[0] + x * t, a[1] + y * t])
}
