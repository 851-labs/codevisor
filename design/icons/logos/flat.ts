import type { Command, Point } from "../source/polygon.ts"

export interface Polyline {
  readonly points: ReadonlyArray<Point>
  readonly isClosed: boolean
}

const STEPS = 12

export const polylines = (commands: ReadonlyArray<Command>): Polyline[] => {
  const lines: { points: Point[]; isClosed: boolean }[] = []
  for (const { letter, points } of commands) {
    if (letter === "M") lines.push({ points: [points[0]!], isClosed: false })
    const line = lines.at(-1)!
    if (letter === "L") line.points.push(points[0]!)
    if (letter === "C") line.points.push(...curve(line.points.at(-1)!, points))
    if (letter === "Z") line.isClosed = true
  }
  return lines.map(({ points, isClosed }) => {
    const apart = points.filter((p, i) => !i || distance(p, points[i - 1]!) > 1e-6)
    if (isClosed && apart.length > 1 && distance(apart[0]!, apart.at(-1)!) < 1e-6) apart.pop()
    return { points: apart, isClosed }
  })
}

const curve = (from: Point, points: ReadonlyArray<Point>): Point[] =>
  Array.from({ length: STEPS }, (_, i) => along(from, points, (i + 1) / STEPS))

export const along = (from: Point, [p, q, to]: ReadonlyArray<Point>, t: number): Point => {
  const shares = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3]
  const all = [from, p!, q!, to!]
  return {
    x: all.reduce((sum, point, i) => sum + point.x * shares[i]!, 0),
    y: all.reduce((sum, point, i) => sum + point.y * shares[i]!, 0)
  }
}

export const distance = (p: Point, q: Point): number => Math.hypot(p.x - q.x, p.y - q.y)
