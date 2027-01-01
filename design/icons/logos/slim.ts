import type { Command, Point } from "../source/polygon.ts"
import { commandsOf } from "./clip.ts"
import { polylines } from "./flat.ts"

const TOLERANCE = 0.02
const SPECK = 0.06

const DETAILED = 400

export const slimmed = (commands: ReadonlyArray<Command>): Command[] => {
  const contours = contoursOf(commands)
    .filter((contour) => !isSpeck(contour))
    .map(withoutShortSteps)
  const count = contours.flat().length
  return contours.flatMap((contour) => (count > DETAILED ? straightened(contour) : contour))
}

const straightened = (contour: ReadonlyArray<Command>): ReadonlyArray<Command> => {
  const [line] = polylines(contour)
  const points = thinned([...line!.points, line!.points[0]!]).slice(0, -1)
  const size = contour.reduce((sum, command) => sum + command.points.length, 0)
  if (points.length < 3) return []
  return points.length < size ? commandsOf([points]) : contour
}

const thinned = (points: ReadonlyArray<Point>): ReadonlyArray<Point> => {
  const [first, last] = [points[0]!, points.at(-1)!]
  const middle = points.slice(1, -1)
  const far = middle.map((p) => awayFrom(p, first, last))
  const most = far.reduce((a, b) => Math.max(a, b), 0)
  if (most < TOLERANCE * 1.5) return middle.length ? [first, last] : points
  const at = far.indexOf(most) + 1
  return [...thinned(points.slice(0, at + 1)), ...thinned(points.slice(at)).slice(1)]
}

const contoursOf = (commands: ReadonlyArray<Command>): Command[][] => {
  const contours: Command[][] = []
  for (const command of commands) {
    if (command.letter === "M") contours.push([])
    contours.at(-1)!.push(command)
  }
  return contours
}

const span = (values: ReadonlyArray<number>): number =>
  values.reduce((a, b) => Math.max(a, b)) - values.reduce((a, b) => Math.min(a, b))

const isSpeck = (contour: ReadonlyArray<Command>): boolean => {
  const points = contour.flatMap((command) => command.points)
  return span(points.map((p) => p.x)) < SPECK && span(points.map((p) => p.y)) < SPECK
}

const withoutShortSteps = (contour: ReadonlyArray<Command>): Command[] => {
  const [start, ...rest] = contour
  const steps = rest.filter(({ letter }) => letter !== "Z")
  const kept: Command[] = [start!]
  for (let i = 0; i < steps.length;) {
    const from = kept.at(-1)!.points.at(-1)!
    let next = i
    const passed: Point[] = []
    while (next < steps.length) {
      const to = steps[next]!.points.at(-1)!
      passed.push(...steps[next]!.points)
      if (!passed.every((p) => isOn(p, from, to))) break
      next++
    }
    if (next > i) kept.push({ letter: "L", points: [steps[next - 1]!.points.at(-1)!] })
    else kept.push(steps[i]!)
    i = Math.max(next, i + 1)
  }
  return [...kept, { letter: "Z", points: [] }]
}

const isOn = (p: Point, from: Point, to: Point): boolean => awayFrom(p, from, to) < TOLERANCE

const awayFrom = (p: Point, from: Point, to: Point): number => {
  const way = { x: to.x - from.x, y: to.y - from.y }
  const square = way.x ** 2 + way.y ** 2
  const share = square ? ((p.x - from.x) * way.x + (p.y - from.y) * way.y) / square : 0
  const near = Math.min(1, Math.max(0, share))
  return Math.hypot(p.x - from.x - way.x * near, p.y - from.y - way.y * near)
}
