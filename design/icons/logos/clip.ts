import type { Command, Point } from "../source/polygon.ts"
import { cross, minus, signedArea } from "../source/polygon.ts"
import { polylines } from "./flat.ts"

export type Ring = ReadonlyArray<Point>

export const clipped = (
  shape: ReadonlyArray<Command>,
  clip: ReadonlyArray<Command>
): ReadonlyArray<Command> | undefined => {
  const [rings, bounds] = [ringsOf(shape), ringsOf(clip)]
  const convex = [bounds, rings].map((all) =>
    all.length === 1 && isConvex(all[0]!) ? all[0]! : undefined
  )
  if (convex[0]) {
    const inside = rings.every((ring) => ring.every((p) => isWithin(p, convex[0]!)))
    return inside ? shape : commandsOf(rings.map((ring) => cutTo(ring, convex[0]!)))
  }
  return convex[1] && commandsOf(bounds.map((ring) => cutTo(ring, convex[1]!)))
}

export const ringsOf = (commands: ReadonlyArray<Command>): Ring[] =>
  polylines(commands)
    .map(({ points }) => points)
    .filter((points) => Math.abs(signedArea(points)) > 1e-4)

const NEAR = 1e-3

const isConvex = (ring: Ring): boolean => {
  const turns = ring
    .map((p, i) => cross(minus(after(ring, i), p), minus(after(ring, i + 1), after(ring, i))))
    .filter((turn) => Math.abs(turn) > NEAR)
  return turns.every((turn) => turn > 0) || turns.every((turn) => turn < 0)
}

const after = (ring: Ring, i: number): Point => ring[(i + 1) % ring.length]!

const sidesOf = (ring: Ring): [Point, Point][] => {
  const turned = signedArea(ring) < 0 ? ring.toReversed() : ring
  return turned.map((p, i) => [p, after(turned, i)])
}
const isInside = (p: Point, [a, b]: [Point, Point]): boolean =>
  cross(minus(b, a), minus(p, a)) >= -NEAR
const isWithin = (p: Point, ring: Ring): boolean => sidesOf(ring).every((side) => isInside(p, side))

const cutTo = (ring: Ring, convex: Ring): Ring =>
  sidesOf(convex).reduce<Ring>(
    (left, side) =>
      left.flatMap((p, i) => {
        const before = left[(i + left.length - 1) % left.length]!
        const crosses = isInside(p, side) !== isInside(before, side)
        return [...(crosses ? [meeting(before, p, side)] : []), ...(isInside(p, side) ? [p] : [])]
      }),
    ring
  )

const meeting = (p: Point, q: Point, [a, b]: [Point, Point]): Point => {
  const way = minus(b, a)
  const [from, to] = [cross(way, minus(p, a)), cross(way, minus(q, a))]
  const share = from / (from - to)
  return { x: p.x + (q.x - p.x) * share, y: p.y + (q.y - p.y) * share }
}

export const commandsOf = (rings: ReadonlyArray<Ring>): Command[] =>
  rings
    .filter((ring) => ring.length > 2)
    .flatMap((ring): Command[] => [
      ...ring.map((p, i): Command => ({ letter: i ? "L" : "M", points: [p] })),
      { letter: "Z", points: [] }
    ])
