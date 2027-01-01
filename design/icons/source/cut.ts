import {
  areaOf,
  commandsOf,
  contoursOf,
  curved,
  endOf,
  mix,
  pointAt,
  splitAt,
  straight,
  straightCurve
} from "./contour.ts"
import type { Contour, Segment } from "./contour.ts"
import { length, minus, unit } from "./polygon.ts"
import type { Command, Point } from "./polygon.ts"
import { angleAt, arcThrough } from "./shapes.ts"

export type Stage = "before" | "after"

interface Gap {
  readonly before: Contour
  readonly after: Contour
}

export interface Cutter {
  readonly beyond: (p: Point) => number
  readonly fill: (removed: Contour, turn: number) => Gap
  readonly remains: (contour: Contour) => Contour
}

export const cutWith =
  (cutters: ReadonlyArray<Cutter>, stage: Stage) =>
  (commands: ReadonlyArray<Command>): Command[] =>
    cutters.flatMap((cutter) =>
      contoursOf(commands).flatMap((contour) => commandsOf(cutContour(contour, cutter)[stage]))
    )

const cutContour = (contour: Contour, cutter: Cutter): Gap => {
  const pieces = piecesOf(contour, cutter.beyond)
  if (pieces.every((piece) => piece.stays)) return { before: contour, after: contour }
  if (!pieces.some((piece) => piece.stays)) {
    const before = cutter.remains(contour)
    return { before, after: gathered(before) }
  }

  const turn = Math.sign(areaOf(contour))
  const parts = runsOf(pieces).map(({ stays, run }) =>
    stays ? { before: run, after: run } : cutter.fill(run, turn)
  )
  return {
    before: parts.flatMap((part) => part.before),
    after: parts.flatMap((part) => part.after)
  }
}

export const slashAcross = (from: Point, to: Point, half: number): Cutter[] => {
  const ahead = unit(minus(to, from))
  const side = (p: Point): number => (p.x - from.x) * ahead.y - (p.y - from.y) * ahead.x
  return [side, (p: Point) => -side(p)].map((distance) => ({
    beyond: (p) => distance(p) - half,
    remains: (contour) => keptAlong(contour, distance),
    fill: (removed) => {
      const before = keptAlong(removed, distance)
      return { before, after: laidStraight(before) }
    }
  }))
}

export interface Notch extends Point {
  readonly toward: Point
  readonly r: number
}

export const notchInCorner = (notch: Notch): Cutter[] => {
  const outsideBy = (p: Point, axis: Axis): number => (notch[axis] - p[axis]) * notch.toward[axis]
  return [
    {
      beyond: (p) => Math.max(outsideBy(p, "x"), outsideBy(p, "y")),
      remains: (contour) => contour,
      fill: (removed) => {
        const halves = removed.flatMap((segment) => splitAt(curved(segment), 0.5))
        const before = halves.length > 2 ? halves : halves.flatMap((half) => splitAt(half, 0.5))
        return { before, after: alongNotch(before, notch) }
      }
    }
  ]
}

type Axis = "x" | "y"

const alongNotch = (before: Contour, notch: Notch): Contour => {
  const [from, to] = [before[0]!.from, endOf(before.at(-1)!)]
  const bend = {
    x: notch.x + notch.toward.x * notch.r,
    y: notch.y + notch.toward.y * notch.r
  }
  const legEnd = (p: Point): Point =>
    Math.abs(p.x - notch.x) < Math.abs(p.y - notch.y)
      ? { x: notch.x, y: bend.y }
      : { x: bend.x, y: notch.y }
  const [start, end] = [legEnd(from), legEnd(to)]
  if (start.x === end.x) return laidStraight(before)

  const angles = [angleAt(bend, start), angleAt(bend, end)] as const
  const turn = ((angles[1] - angles[0] + 540) % 360) - 180
  const last = before.length
  const first = Math.max(1, Math.floor(last / 3))
  const second = last - first
  const steps = second - first
  return [
    ...straightThrough(from, start, first),
    ...arcThrough(
      bend,
      notch.r,
      Array.from({ length: steps + 1 }, (_, i) => angles[0] + (turn * i) / steps)
    ),
    ...straightThrough(end, to, last - second)
  ]
}

const straightThrough = (a: Point, b: Point, count: number): Segment[] =>
  Array.from({ length: count }, (_, i) =>
    straightCurve(mix(a, b, i / count), mix(a, b, (i + 1) / count))
  )

interface Piece {
  readonly stays: boolean
  readonly segment: Segment
}

const piecesOf = (contour: Contour, beyond: (p: Point) => number): Piece[] =>
  contour.flatMap((segment) =>
    splitWhereZero(segment, (t) => beyond(pointAt(segment, t))).map((part) => ({
      stays: beyond(pointAt(part, 0.5)) >= 0,
      segment: part
    }))
  )

const SAMPLES = 24

const splitWhereZero = (segment: Segment, value: (t: number) => number): Segment[] => {
  const crossings = Array.from({ length: SAMPLES }, (_, i) => i / SAMPLES).flatMap((t) => {
    const [low, high] = [value(t), value(t + 1 / SAMPLES)]
    return low >= 0 === high >= 0 ? [] : [crossingIn(value, t, t + 1 / SAMPLES)]
  })
  let [rest, done] = [segment, 0]
  const parts = crossings.map((t) => {
    const [part, after] = splitAt(rest, (t - done) / (1 - done))
    ;[rest, done] = [after, t]
    return part
  })
  return [...parts, rest]
}

const crossingIn = (value: (t: number) => number, from: number, to: number): number => {
  let [low, high] = [from, to]
  const startsOutside = value(from) >= 0
  for (let i = 0; i < 40; i++) {
    const middle = (low + high) / 2
    if (value(middle) >= 0 === startsOutside) low = middle
    else high = middle
  }
  return (low + high) / 2
}

interface Run {
  readonly stays: boolean
  readonly run: Segment[]
}

const runsOf = (pieces: ReadonlyArray<Piece>): Run[] => {
  const start = pieces.findIndex((piece, i) => piece.stays && !pieces.at(i - 1)!.stays)
  const runs: Run[] = []
  for (const { stays, segment } of [...pieces.slice(start), ...pieces.slice(0, start)]) {
    if (runs.at(-1)?.stays === stays) runs.at(-1)!.run.push(segment)
    else runs.push({ stays, run: [segment] })
  }
  return runs
}

const keptAlong = (contour: Contour, distance: (p: Point) => number): Contour => {
  const kept = piecesOf(contour, distance).filter((piece) => piece.stays)
  const closed = length(minus(contour[0]!.from, endOf(contour.at(-1)!))) < 1e-6
  return kept.flatMap(({ segment }, i) => {
    const next = kept[i + 1] ?? (closed ? kept[0] : undefined)
    if (!next || length(minus(next.segment.from, endOf(segment))) < 1e-6) return [segment]
    return [segment, straight(endOf(segment), next.segment.from)]
  })
}

const laidStraight = (contour: Contour): Contour => {
  const [from, to] = [contour[0]!.from, endOf(contour.at(-1)!)]
  const places = sharesOf(contour).map((share) => mix(from, to, share))
  return contour.map(({ letter }, i) => {
    const [a, b] = [places[i]!, places[i + 1]!]
    return letter === "L" ? straight(a, b) : straightCurve(a, b)
  })
}

const sharesOf = (contour: Contour): number[] => {
  const sizes = contour.map((segment) => length(minus(endOf(segment), segment.from)))
  const all = sizes.reduce((sum, size) => sum + size, 0)
  let passed = 0
  return [0, ...sizes.map((size) => (passed += size) / all)]
}

const gathered = (contour: Contour): Contour => {
  const [first] = contour
  if (!first) return []
  return contour.map(({ letter }) =>
    letter === "L" ? straight(first.from, first.from) : straightCurve(first.from, first.from)
  )
}
