import ClipperLib from "clipper-lib"

import type { Point } from "../geometry/math.js"
import { gap, oriented, ringOf, toPath, WIDE } from "./rings.js"
import type { Ring } from "./rings.js"
import { both } from "./shapes.js"
import type { Region } from "./shapes.js"
import { cos, length, sin } from "./steady.js"

export type Cut = (p: Point) => number
export interface Fan {
  readonly ring: Ring
  readonly middle: Point
  readonly cuts: ReadonlyArray<Cut>
}

export const fansOf = (region: Region, cuts: ReadonlyArray<Cut>): Fan[] =>
  piecesOf(region).flatMap(({ outer, holes }) => {
    if (holes.length) {
      const hole = ringOf(holes[0]!)
      const xs = hole.map(([x]) => x)
      const middle = (Math.min(...xs) + Math.max(...xs)) / 2
      return halved([outer, ...holes], { through: [middle, 0], way: [0, 1] }, cuts)
    }
    const ring = cleaned(ringOf(outer))
    if (area(ring) < TINY) return []
    const middle = middleOf(ring)
    if (middle) return [{ ring, middle, cuts }]
    const best = linesThrough(ring)
      .map((line) => ({ line, cost: costOf([outer], line) }))
      .reduce((a, b) => (b.cost < a.cost ? b : a))
    return halved([outer], best.line, cuts)
  })

interface Piece {
  readonly outer: ClipperLib.Path
  readonly holes: Region
}
const piecesOf = (region: Region): Piece[] => {
  const tree = new ClipperLib.PolyTree()
  const clipper = new ClipperLib.Clipper()
  const rule = ClipperLib.PolyFillType.pftNonZero
  clipper.AddPaths(region, ClipperLib.PolyType.ptSubject, true)
  clipper.Execute(ClipperLib.ClipType.ctUnion, tree, rule, rule)
  return ClipperLib.JS.PolyTreeToExPolygons(tree)
}

const TINY = 0.5

interface Line {
  readonly through: Point
  readonly way: Point
}
const halvesOf = (region: Region, { through: [x, y], way }: Line): Region[] => {
  const size = length(way[0], way[1]) / WIDE
  const [u, v] = [way[0] / size, way[1] / size]
  return [1, -1].map((side) =>
    both(region, [
      oriented(
        toPath([
          [x - u, y - v],
          [x + u, y + v],
          [x + u - v * side, y + v + u * side],
          [x - u - v * side, y - v + u * side]
        ])
      )
    ])
  )
}
const halved = (region: Region, line: Line, cuts: ReadonlyArray<Cut>): Fan[] => {
  const { through, way } = line
  const cut: Cut = ([x, y]) =>
    Math.abs(way[0] * (y - through[1]) - way[1] * (x - through[0])) / length(way[0], way[1])
  return halvesOf(region, line).flatMap((half) => fansOf(half, [...cuts, cut]))
}

const MOST_CORNERS = 12
const linesThrough = (ring: Ring): Line[] => {
  const inward = ring.flatMap((p, i) => (isInward(ring, i) ? [{ p, i }] : []))
  const step = Math.max(1, Math.ceil(inward.length / MOST_CORNERS))
  const through = inward
    .filter((_, i) => i % step === 0)
    .flatMap(({ p, i }): Line[] => {
      const [before, next] = [ring.at(i - 1)!, ring[(i + 1) % ring.length]!]
      const ways: Point[] = [
        [1, 0],
        [0, 1],
        [p[0] - before[0], p[1] - before[1]],
        [next[0] - p[0], next[1] - p[1]]
      ]
      return ways.map((way) => ({ through: p, way }))
    })
  const [xs, ys] = [ring.map(([x]) => x), ring.map(([, y]) => y)]
  const middle: Point = [
    (Math.min(...xs) + Math.max(...xs)) / 2,
    (Math.min(...ys) + Math.max(...ys)) / 2
  ]
  return [...through, { through: middle, way: [1, 0] }, { through: middle, way: [0, 1] }]
}
const costOf = (region: Region, line: Line): number => {
  const halves = halvesOf(region, line)
  if (halves.some((half) => !half.length)) return Number.POSITIVE_INFINITY
  return halves
    .flatMap(piecesOf)
    .map(({ outer }) => cleaned(ringOf(outer)))
    .reduce((sum, ring) => {
      if (area(ring) < TINY) return sum
      return sum + ring.length + (middleOf(ring) ? 0 : 6 + 3 * inwardOf(ring))
    }, 0)
}
const isInward = (ring: Ring, i: number): boolean =>
  turn(ring.at(i - 1)!, ring[i]!, ring[(i + 1) % ring.length]!) < 0
const inwardOf = (ring: Ring): number => ring.filter((_, i) => isInward(ring, i)).length

const middleOf = (ring: Ring): Point | undefined => {
  const box: Ring = [
    [-WIDE, -WIDE],
    [WIDE, -WIDE],
    [WIDE, WIDE],
    [-WIDE, WIDE]
  ]
  const seen = ring.reduce<Ring>((left, _, i) => seenFrom(left, ring, i), box)
  const size = seen.length > 2 ? area(seen) : 0
  if (size < Math.min(0.5, area(ring) / 50)) return undefined
  const sum = seen.reduce<Point>(
    ([x, y], p, i) => {
      const q = seen[(i + 1) % seen.length]!
      const weight = (p[0] * q[1] - q[0] * p[1]) / (6 * size)
      return [x + (p[0] + q[0]) * weight, y + (p[1] + q[1]) * weight]
    },
    [0, 0]
  )
  return sum
}
const WIDEST = (140 / 180) * Math.PI
const turned = (from: Point, to: Point, angle: number): Point => {
  const [x, y] = [to[0] - from[0], to[1] - from[1]]
  return [x * cos(angle) - y * sin(angle), x * sin(angle) + y * cos(angle)]
}
const seenFrom = (left: Ring, ring: Ring, i: number): Ring => {
  const [before, a, b, next] = [-1, 0, 1, 2].map((n) => ring[(i + n + ring.length) % ring.length]!)
  let seen = beside(left, a!, b!)
  if (turn(before!, a!, b!) < 0) {
    const [x, y] = turned(a!, b!, WIDEST)
    seen = beside(seen, a!, [a![0] - x, a![1] - y])
  }
  if (turn(a!, b!, next!) < 0) {
    const [x, y] = turned(b!, a!, -WIDEST)
    seen = beside(seen, b!, [b![0] + x, b![1] + y])
  }
  return seen
}
const beside = (ring: Ring, a: Point, b: Point): Ring =>
  ring.flatMap((p, i) => {
    const before = ring.at(i - 1)!
    const [from, to] = [turn(a, b, before), turn(a, b, p)]
    const share = from / (from - to)
    const meeting: Point = [
      before[0] + (p[0] - before[0]) * share,
      before[1] + (p[1] - before[1]) * share
    ]
    return [...(from >= 0 === to >= 0 ? [] : [meeting]), ...(to >= 0 ? [p] : [])]
  })

const cleaned = (ring: Ring): Ring => {
  const apart = ring.filter((p, i) => gap(p, ring[(i + 1) % ring.length]!) > 0.03)
  return area(apart) < 0 ? apart.toReversed() : apart
}
const area = (ring: Ring): number =>
  ring.reduce(
    (sum, [x, y], i) =>
      sum + x * ring[(i + 1) % ring.length]![1] - y * ring[(i + 1) % ring.length]![0],
    0
  ) / 2
const turn = (a: Point, b: Point, c: Point): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
