import { at, cross, dot, length, minus, plus, times, unit } from "./polygon.ts"
import type { Corner, Point } from "./polygon.ts"

const CLOSE = 1e-6

interface Bow {
  readonly start: Point
  readonly heading: Point
  readonly middle: Point
  readonly r: number
}

export interface Bend {
  readonly before: Point
  readonly corner: Corner
  readonly after: Point
}

export const trimmed = (
  bends: ReadonlyArray<Bend>,
  corners: ReadonlyArray<Corner>,
  isClosed: boolean
): Corner[] => {
  const result = [...corners]
  const placeOf = (i: number): number => (isClosed ? (i + corners.length) % corners.length : i)
  corners.forEach((corner, i) => {
    if (corner.r !== undefined && corner.r > 0) return
    const [last, next] = [placeOf(i - 1), placeOf(i + 1)]
    const [before, after] = [result[last], result[next]]
    if (!before || !after) return
    const arriving = overshoot(before, headingsOf(bends[last]!), corner)
    const leaving = overshoot(after, turnedAround(headingsOf(bends[next]!)), corner)
    if (!arriving && !leaving) return
    const meeting = meetingOf(arriving, leaving, corner, headingsOf(bends[i]!))
    if (!meeting) return
    result[i] = at(meeting.x, meeting.y, corner.r)
    if (arriving) result[last] = shortened(arriving, meeting)
    if (leaving) result[next] = shortened(leaving, meeting)
  })
  return result
}

interface Headings {
  readonly arriving: Point
  readonly leaving: Point
}

const headingsOf = ({ before, corner, after }: Bend): Headings => ({
  arriving: unit(minus(corner, before)),
  leaving: unit(minus(after, corner))
})
const turnedAround = ({ arriving, leaving }: Headings): Headings => ({
  arriving: times(leaving, -1),
  leaving: times(arriving, -1)
})

const overshoot = (
  bent: Corner,
  { arriving, leaving }: Headings,
  corner: Point
): Bow | undefined => {
  if (!bent.r) return undefined
  const turn = Math.atan2(cross(arriving, leaving), dot(arriving, leaving))
  const reach = bent.r * Math.tan(Math.abs(turn) / 2)
  if (reach < dot(minus(corner, bent), leaving) + CLOSE) return undefined
  const start = minus(bent, times(arriving, reach))
  const inward = Math.sign(turn) * bent.r
  return {
    start,
    heading: arriving,
    middle: plus(start, { x: -arriving.y * inward, y: arriving.x * inward }),
    r: bent.r
  }
}

const meetingOf = (
  arriving: Bow | undefined,
  leaving: Bow | undefined,
  corner: Point,
  headings: Headings
): Point | undefined => {
  const all =
    arriving && leaving
      ? ofTwoBows(arriving, leaving)
      : ofBowAndLine(arriving ?? leaving!, corner, arriving ? headings.leaving : headings.arriving)
  return all.toSorted((a, b) => length(minus(a, corner)) - length(minus(b, corner)))[0]
}

const ofTwoBows = (a: Bow, b: Bow): Point[] => {
  const across = minus(b.middle, a.middle)
  const far = length(across)
  const along = (far ** 2 + a.r ** 2 - b.r ** 2) / (2 * far)
  const aside = a.r ** 2 - along ** 2
  if (aside < 0) return []
  const ahead = unit(across)
  const foot = plus(a.middle, times(ahead, along))
  const off = times({ x: -ahead.y, y: ahead.x }, Math.sqrt(aside))
  return [plus(foot, off), minus(foot, off)]
}

const ofBowAndLine = (bow: Bow, from: Point, ahead: Point): Point[] => {
  const foot = plus(from, times(ahead, dot(minus(bow.middle, from), ahead)))
  const half = bow.r ** 2 - length(minus(foot, bow.middle)) ** 2
  if (half < 0) return []
  const off = times(ahead, Math.sqrt(half))
  return [plus(foot, off), minus(foot, off)]
}

const shortened = ({ start, heading, middle, r }: Bow, end: Point): Corner => {
  const [from, to] = [minus(start, middle), minus(end, middle)]
  const turn = Math.abs(Math.atan2(cross(from, to), dot(from, to)))
  const corner = plus(start, times(heading, r * Math.tan(turn / 2)))
  return at(corner.x, corner.y, r)
}
