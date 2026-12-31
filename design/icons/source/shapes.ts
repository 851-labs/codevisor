import type { Segment } from "./contour.ts"
import { at, dot, length, minus, plus, times, unit } from "./polygon.ts"
import type { Corner, Point } from "./polygon.ts"

export const EASE = 0.18

const DEGREE = Math.PI / 180
const WIDEST_TURN = 91

export interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export const body = (box: Box, shoulder: number, foot: number): Corner[] => [
  at(box.left, box.top, shoulder, EASE),
  at(box.right, box.top, shoulder, EASE),
  at(box.right, box.bottom, foot, EASE),
  at(box.left, box.bottom, foot, EASE)
]

export const circle = (x: number, y: number, r: number): Corner[] => [
  at(x - r, y - r, r),
  at(x + r, y - r, r),
  at(x + r, y + r, r),
  at(x - r, y + r, r)
]

const curvesFor = (from: number, to: number): number =>
  Math.max(1, Math.ceil(Math.abs(to - from) / WIDEST_TURN))

export const arc = (
  x: number,
  y: number,
  r: number,
  from: number,
  to: number,
  count = curvesFor(from, to)
): Corner[] => {
  const step = (to - from) / count
  const far = r / Math.cos((Math.abs(step) / 2) * DEGREE)
  const tips = Array.from({ length: count }, (_, i) =>
    onCircle({ x, y }, far, from + step * (i + 0.5))
  )

  return [
    onCircle({ x, y }, r, from),
    ...tips.map((p) => at(p.x, p.y, r)),
    onCircle({ x, y }, r, to)
  ]
}

export const arcThrough = (middle: Point, r: number, angles: ReadonlyArray<number>): Segment[] =>
  angles.slice(1).map((b, i) => {
    const a = angles[i]!
    const handle = (4 / 3) * Math.tan(((b - a) * DEGREE) / 4) * r
    const [start, end] = [onCircle(middle, r, a), onCircle(middle, r, b)]
    return {
      letter: "C",
      from: start,
      points: [onCircle(start, handle, a + 90), onCircle(end, -handle, b + 90), end]
    }
  })

export interface Lobe extends Point {
  readonly r: number
  readonly hollow?: number
}

export const lobes = (all: ReadonlyArray<Lobe>): Corner[] => {
  const joins = all.map((lobe, i) => joinOf(lobe, all[(i + 1) % all.length]!))
  return all.flatMap((lobe, i) => {
    const from = joins[(i + all.length - 1) % all.length]!.arrive
    return [...tipsBetween(lobe, from, joins[i]!.leave), ...joins[i]!.between]
  })
}

export const lobesAlong = (all: ReadonlyArray<Lobe>, from: number, to: number): Corner[] => {
  const joins = all.slice(0, -1).map((lobe, i) => joinOf(lobe, all[i + 1]!))
  const starts = [from, ...joins.map((j) => j.arrive)]
  const ends = [...joins.map((j) => j.leave), to]
  const between = all.flatMap((lobe, i) => [
    ...tipsBetween(lobe, starts[i]!, ends[i]!),
    ...(joins[i]?.between ?? [])
  ])

  return [onCircle(all[0]!, all[0]!.r, from), ...between, onCircle(all.at(-1)!, all.at(-1)!.r, to)]
}

export const rotated = (
  points: ReadonlyArray<Corner>,
  degrees: number,
  around: Point = { x: 8, y: 8 }
): Corner[] => {
  const ahead = onCircle({ x: 0, y: 0 }, 1, degrees)
  return points.map((p) => {
    const from = minus(p, around)
    const x = dot(from, { x: ahead.x, y: -ahead.y })
    const y = dot(from, { x: ahead.y, y: ahead.x })
    return at(around.x + x, around.y + y, p.r, p.ease)
  })
}

export const moved = (points: ReadonlyArray<Corner>, x: number, y: number): Corner[] =>
  points.map((p) => at(p.x + x, p.y + y, p.r, p.ease))

export const mirrored = (points: ReadonlyArray<Corner>): Corner[] =>
  points.map((p) => at(16 - p.x, p.y, p.r, p.ease))

export const flipped = (points: ReadonlyArray<Corner>): Corner[] =>
  points.map((p) => at(p.x, 16 - p.y, p.r, p.ease))

export const meeting = (a: Lobe, b: Lobe): Point => {
  const far = length(minus(b, a))
  const ahead = unit(minus(b, a))
  const along = (far ** 2 + a.r ** 2 - b.r ** 2) / (2 * far)
  return plus(
    a,
    plus(times(ahead, along), times({ x: ahead.y, y: -ahead.x }, Math.sqrt(a.r ** 2 - along ** 2)))
  )
}

export const angleAt = (middle: Point, p: Point): number => angleOf(minus(p, middle))

const onCircle = (middle: Point, r: number, angle: number): Point => ({
  x: middle.x + r * Math.cos(angle * DEGREE),
  y: middle.y + r * Math.sin(angle * DEGREE)
})

const angleOf = (p: Point): number => (Math.atan2(p.y, p.x) / DEGREE + 360) % 360

const tipsBetween = (lobe: Lobe, from: number, to: number): Corner[] =>
  arc(lobe.x, lobe.y, lobe.r, from, to < from ? to + 360 : to).slice(1, -1)

interface Join {
  readonly leave: number
  readonly arrive: number
  readonly between: ReadonlyArray<Corner>
}

const joinOf = (a: Lobe, b: Lobe): Join => {
  if (a.hollow === undefined) return straightJoin(a, b)
  return hollowJoin(a, b, a.hollow)
}

const straightJoin = (a: Lobe, b: Lobe): Join => {
  const ahead = unit(minus(b, a))
  const lean = (a.r - b.r) / length(minus(b, a))
  const out = plus(times(ahead, lean), times({ x: ahead.y, y: -ahead.x }, Math.sqrt(1 - lean ** 2)))
  return { leave: angleOf(out), arrive: angleOf(out), between: [] }
}

const hollowJoin = (a: Lobe, b: Lobe, hollow: number): Join => {
  const middle = meeting({ ...a, r: a.r + hollow }, { ...b, r: b.r + hollow })
  const back = angleAt(middle, a)
  const turn = ((back - angleAt(middle, b) + 540) % 360) - 180
  return {
    leave: angleAt(a, middle),
    arrive: angleAt(b, middle),
    between: arc(middle.x, middle.y, hollow, back, back - turn).slice(1, -1)
  }
}
