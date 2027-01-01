import type { Command, Point } from "../source/polygon.ts"
import { commandsOf } from "./clip.ts"
import { distance, polylines } from "./flat.ts"
import type { Polyline } from "./flat.ts"

export interface Line {
  readonly width: number
  readonly cap: string
  readonly join: string
  readonly limit: number
}
const SMOOTH = 0.2

export const stroked = (commands: ReadonlyArray<Command>, line: Line): Command[] =>
  commandsOf(polylines(commands).flatMap((run) => strokeOf(run, line)))

const strokeOf = ({ points, isClosed }: Polyline, line: Line): Point[][] => {
  const half = line.width / 2
  if (points.length < 2) return line.cap === "round" && points[0] ? [disc(points[0], half)] : []
  const count = isClosed ? points.length : points.length - 1
  const sides = Array.from({ length: count }, (_, i) => {
    const [a, b] = [points[i]!, points[(i + 1) % points.length]!]
    const far = distance(a, b)
    return { a, b, way: { x: (b.x - a.x) / far, y: (b.y - a.y) / far } }
  })
  const pieces = sides.map(({ a, b, way }, i) => {
    const grows = line.cap === "square" && !isClosed
    const [start, end] = [grows && !i ? half : 0, grows && i === count - 1 ? half : 0]
    const side = { x: -way.y * half, y: way.x * half }
    const [from, to] = [beyond(a, way, -start), beyond(b, way, end)]
    return [
      beyond(from, side, -1),
      beyond(to, side, -1),
      beyond(to, side, 1),
      beyond(from, side, 1)
    ]
  })
  const joins = (isClosed ? sides : sides.slice(1)).flatMap((next, i) =>
    join(sides[isClosed ? (i + count - 1) % count : i]!.way, next.way, next.a, half, line)
  )
  const ends = line.cap === "round" && !isClosed ? [points[0]!, points.at(-1)!] : []
  return [...pieces, ...joins, ...ends.map((p) => disc(p, half))]
}

const beyond = (p: Point, way: Point, far: number): Point => ({
  x: p.x + way.x * far,
  y: p.y + way.y * far
})

const join = (before: Point, next: Point, at: Point, half: number, line: Line): Point[][] => {
  const turn = before.x * next.y - before.y * next.x
  const isSmooth = Math.abs(turn) < SMOOTH && before.x * next.x + before.y * next.y > 0
  if (isSmooth && half * turn * turn < 1e-3) return []
  if (line.join === "round" && !isSmooth) return [disc(at, half)]
  const side = turn > 0 ? -1 : 1
  const a = { x: at.x - before.y * half * side, y: at.y + before.x * half * side }
  const b = { x: at.x - next.y * half * side, y: at.y + next.x * half * side }
  const middle = { x: (a.x + b.x) / 2 - at.x, y: (a.y + b.y) / 2 - at.y }
  const near = Math.hypot(middle.x, middle.y)
  const isSharp = (isSmooth || line.join === "miter") && near > 1e-6 && half / near <= line.limit
  const tip = isSharp ? [beyond(at, middle, (half / near) ** 2)] : []
  const corner = [at, a, ...tip, b]
  return [side < 0 ? corner : corner.toReversed()]
}

const disc = ({ x, y }: Point, half: number): Point[] => {
  const count = half < 0.5 ? 8 : 16
  return Array.from({ length: count }, (_, i) => ({
    x: x + half * Math.cos((i * 2 * Math.PI) / count),
    y: y + half * Math.sin((i * 2 * Math.PI) / count)
  }))
}
