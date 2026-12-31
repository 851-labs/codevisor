import { minus, plus, times } from "./polygon.ts"
import type { Command, Point } from "./polygon.ts"

export interface Segment {
  readonly letter: "L" | "C"
  readonly from: Point
  readonly points: ReadonlyArray<Point>
}

export type Contour = ReadonlyArray<Segment>

export const contoursOf = (commands: ReadonlyArray<Command>): Contour[] => {
  const contours: Segment[][] = []
  let from: Point = { x: 0, y: 0 }
  for (const { letter, points } of commands) {
    if (letter === "Z") continue
    if (letter === "M") contours.push([])
    else contours.at(-1)!.push({ letter, from, points })
    from = points.at(-1)!
  }
  return contours
}

export const commandsOf = (contour: Contour): Command[] => {
  const [first] = contour
  if (!first) return []
  return [
    { letter: "M", points: [first.from] },
    ...contour.map(({ letter, points }) => ({ letter, points })),
    { letter: "Z", points: [] }
  ]
}

export const endOf = (segment: Segment): Point => segment.points.at(-1)!

export const mix = (a: Point, b: Point, t: number): Point => plus(a, times(minus(b, a), t))

export const straight = (from: Point, to: Point): Segment => ({ letter: "L", from, points: [to] })

export const straightCurve = (from: Point, to: Point): Segment => ({
  letter: "C",
  from,
  points: [mix(from, to, 1 / 3), mix(from, to, 2 / 3), to]
})

export const curved = (segment: Segment): Segment =>
  segment.letter === "C" ? segment : straightCurve(segment.from, endOf(segment))

export const pointAt = (segment: Segment, t: number): Point => endOf(splitAt(segment, t)[0])

export const splitAt = (segment: Segment, t: number): [Segment, Segment] => {
  const { letter, from, points } = segment
  if (letter === "L") {
    const middle = mix(from, points[0]!, t)
    return [straight(from, middle), straight(middle, points[0]!)]
  }
  const [a, b, c] = [from, ...points].slice(0, 3).map((p, i) => mix(p, points[i]!, t))
  const [d, e] = [mix(a!, b!, t), mix(b!, c!, t)]
  const middle = mix(d, e, t)
  return [
    { letter, from, points: [a!, d, middle] },
    { letter, from: middle, points: [e, c!, points[2]!] }
  ]
}

export const areaOf = (contour: Contour): number =>
  contour
    .flatMap((segment) => [segment.from, ...segment.points.slice(0, -1)])
    .reduce((sum, p, i, all) => {
      const q = all[(i + 1) % all.length]!
      return sum + (p.x * q.y - p.y * q.x) / 2
    }, 0)
