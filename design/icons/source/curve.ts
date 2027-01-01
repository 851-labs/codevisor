import { at, cross, dot, length, minus, plus, times, unit } from "./polygon.ts"
import type { Corner, Point } from "./polygon.ts"

const DEGREE = Math.PI / 180
const STRAIGHT = 1e-4

export interface Knot extends Point {
  readonly arrive?: number
  readonly leave?: number
}

export const via = (x: number, y: number, heading?: number): Knot =>
  heading === undefined ? { x, y } : { x, y, arrive: heading, leave: heading }

export const tip = (x: number, y: number, arrive: number, leave: number): Knot => ({
  x,
  y,
  arrive,
  leave
})

export const curve = (knots: ReadonlyArray<Knot>): Corner[] => {
  const last = knots.length - 1
  const between = knots
    .slice(0, -1)
    .flatMap((knot, i) => [
      ...(i > 0 && isSharp(knot) ? [at(knot.x, knot.y)] : []),
      ...twoArcs(
        knot,
        headingAt(knots, i, "leave"),
        knots[i + 1]!,
        headingAt(knots, i + 1, "arrive")
      )
    ])
  return [at(knots[0]!.x, knots[0]!.y), ...between, at(knots[last]!.x, knots[last]!.y)]
}

export const loop = (knots: ReadonlyArray<Knot>): Corner[] =>
  knots.flatMap((knot, i) => {
    const next = (i + 1) % knots.length
    const around = [knots.at(i - 1)!, ...knots.slice(i), ...knots.slice(0, i), knot]
    return [
      ...(isSharp(knot) ? [at(knot.x, knot.y)] : []),
      ...twoArcs(
        knot,
        headingAt(around, 1, "leave"),
        knots[next]!,
        headingAt([knot, knots[next]!, knots[(next + 1) % knots.length]!], 1, "arrive")
      )
    ]
  })

const isSharp = ({ arrive, leave }: Knot): boolean => arrive !== leave

const headingAt = (knots: ReadonlyArray<Knot>, i: number, side: "arrive" | "leave"): Point => {
  const knot = knots[i]!
  const given = knot[side]
  if (given !== undefined) return { x: Math.cos(given * DEGREE), y: Math.sin(given * DEGREE) }
  const [before, after] = [knots[i - 1], knots[i + 1]]
  if (!before || !after) throw new Error("The first and the last knot need a heading")
  return alongCircle(before, knot, after)
}

const alongCircle = (a: Point, b: Point, c: Point): Point => {
  const [back, ahead] = [minus(b, a), minus(c, b)]
  return unit(plus(times(back, 1 / length(back) ** 2), times(ahead, 1 / length(ahead) ** 2)))
}

const twoArcs = (from: Point, leaving: Point, to: Point, arriving: Point): Corner[] => {
  const across = minus(to, from)
  const reach = reachOf(across, leaving, arriving)
  const first = plus(from, times(leaving, reach))
  const second = minus(to, times(arriving, reach))
  const middle = unit(minus(second, first))
  return [...bend(first, reach, leaving, middle), ...bend(second, reach, middle, arriving)]
}

const reachOf = (across: Point, leaving: Point, arriving: Point): number => {
  const along = dot(across, plus(leaving, arriving))
  const turned = 2 * (1 - dot(leaving, arriving))
  if (turned < STRAIGHT) return dot(across, across) / (2 * along)
  return (Math.sqrt(along ** 2 + turned * dot(across, across)) - along) / turned
}

const bend = (corner: Point, reach: number, before: Point, after: Point): Corner[] => {
  const turn = Math.abs(Math.atan2(cross(before, after), dot(before, after)))
  return turn < STRAIGHT ? [] : [at(corner.x, corner.y, reach / Math.tan(turn / 2))]
}
