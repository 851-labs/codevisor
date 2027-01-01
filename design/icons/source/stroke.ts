import { aside, at, cross, minus, plus, signedArea, times, unit } from "./polygon.ts"
import type { Corner, Point } from "./polygon.ts"
import { trimmed } from "./trim.ts"
import type { Bend } from "./trim.ts"

export const END_ROUND = 0.46
export const JOIN_ROUND = 0.64

export interface StrokeEnds {
  readonly start?: number
  readonly end?: number
}

export const strokeOpen = (
  line: ReadonlyArray<Corner>,
  half: number,
  ends: StrokeEnds = {}
): Corner[] => {
  const first = unit(minus(line[1]!, line[0]!))
  const last = unit(minus(line.at(-1)!, line.at(-2)!))
  return [
    ...cap(line[0]!, times(first, -1), half, ends.start ?? END_ROUND),
    ...sideOf(bends(line), half, "left", false),
    ...cap(line.at(-1)!, last, half, ends.end ?? END_ROUND),
    ...sideOf(bends(line), half, "right", false).toReversed()
  ]
}

export const grow = (polygon: ReadonlyArray<Corner>, by: number): Corner[] =>
  sideOf(turns(polygon), by, outside(polygon), true)

export const shrink = (polygon: ReadonlyArray<Corner>, by: number): Corner[] =>
  sideOf(turns(polygon), by, outside(polygon) === "left" ? "right" : "left", true)

type Side = "left" | "right"

const outside = (polygon: ReadonlyArray<Corner>): Side =>
  signedArea(polygon) > 0 ? "left" : "right"

const cap = (end: Point, ahead: Point, half: number, round: number): Corner[] => {
  const out = times(aside(ahead), half)
  return [plus(end, out), minus(end, out)].map((p) => at(p.x, p.y, half * round))
}

const bends = (line: ReadonlyArray<Corner>): Bend[] =>
  line.slice(1, -1).map((corner, i) => ({ before: line[i]!, corner, after: line[i + 2]! }))

const turns = (polygon: ReadonlyArray<Corner>): Bend[] =>
  polygon.map((corner, i) => ({
    before: polygon.at(i - 1)!,
    corner,
    after: polygon[(i + 1) % polygon.length]!
  }))

const sideOf = (all: ReadonlyArray<Bend>, by: number, side: Side, isClosed: boolean): Corner[] =>
  trimmed(
    all,
    all.map((bend) => movedCorner(bend, by, side)),
    isClosed
  )

const movedCorner = ({ before, corner, after }: Bend, by: number, side: Side): Corner => {
  const arriving = unit(minus(corner, before))
  const leaving = unit(minus(after, corner))
  const bisector = plus(aside(arriving), aside(leaving))
  const signed = side === "left" ? by : -by
  const moved = plus(corner, times(bisector, (2 * signed) / (bisector.x ** 2 + bisector.y ** 2)))

  const onOuterSide = cross(arriving, leaving) > 0 === (side === "left")
  const growth = onOuterSide ? by : -by
  if (corner.r !== undefined)
    return at(moved.x, moved.y, Math.max(0, corner.r + growth), easeAfter(corner, growth))
  if (onOuterSide) return at(moved.x, moved.y, Math.max(0, by * JOIN_ROUND))
  return at(moved.x, moved.y, 0)
}

const easeAfter = (corner: Corner, growth: number): number | undefined => {
  if (!corner.ease || !corner.r) return corner.ease
  const radius = corner.r + growth
  return radius > 0 ? (corner.r * corner.ease) / radius : 0
}
