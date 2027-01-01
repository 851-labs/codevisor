import type { Command, Point } from "./polygon.ts"

export interface Impression {
  readonly ink: number
  readonly darkness: number
  readonly spot: number
  readonly size: number
  readonly center: Point
}

export type Layers = ReadonlyArray<ReadonlyArray<Command>>

const GRID = 16
const MARGIN = 6
const PER_UNIT = 4
const SIDE = (GRID + 2 * MARGIN) * PER_UNIT
const ROWS_IN_PIXEL = 8
const CURVE_STEPS = 8
const BLUR = 1.1
const SQUINT = 2.4

export const impressionOf = (layers: Layers): Impression => {
  const sharp = inked(layers)
  const ink = sharp.reduce((sum, v) => sum + v, 0)
  const soft = blurred(sharp, BLUR)
  return {
    ink: ink / PER_UNIT ** 2,
    darkness: soft.reduce((sum, v) => sum + v * v, 0) / ink,
    spot: blurred(sharp, SQUINT).reduce((most, v) => Math.max(most, v), 0),
    size: Math.sqrt(hullAreaOf(layers)),
    center: centerOf(sharp, ink)
  }
}

const inked = (layers: Layers): Float64Array => {
  const picture = new Float64Array(SIDE * SIDE)
  for (const layer of layers) {
    const own = new Float64Array(SIDE * SIDE)
    crossingsOf(edgesOf(layer)).forEach((crossings, row) => {
      paintRow(own, Math.floor(row / ROWS_IN_PIXEL) * SIDE, crossings)
    })
    own.forEach((v, i) => (picture[i] = Math.max(picture[i]!, v)))
  }
  return picture
}

interface Crossing {
  readonly x: number
  readonly way: number
}

type Edge = readonly [Point, Point]

const onPicture = (p: Point): Point => ({
  x: (p.x + MARGIN) * PER_UNIT,
  y: (p.y + MARGIN) * PER_UNIT
})

const edgesOf = (commands: ReadonlyArray<Command>): Edge[] =>
  contoursOf(commands).flatMap((points) =>
    points.map((p, i): Edge => [onPicture(p), onPicture(points[(i + 1) % points.length]!)])
  )

const contoursOf = (commands: ReadonlyArray<Command>): Point[][] => {
  const contours: Point[][] = []
  for (const { letter, points } of commands) {
    if (letter === "M") contours.push([])
    const contour = contours.at(-1)!
    if (letter === "C") contour.push(...alongCurve(contour.at(-1)!, points))
    else contour.push(...points)
  }
  return contours
}

const alongCurve = (from: Point, [a, b, to]: ReadonlyArray<Point>): Point[] =>
  Array.from({ length: CURVE_STEPS }, (_, i) => {
    const t = (i + 1) / CURVE_STEPS
    const mix = (key: "x" | "y"): number =>
      (1 - t) ** 3 * from[key] +
      3 * (1 - t) ** 2 * t * a![key] +
      3 * (1 - t) * t ** 2 * b![key] +
      t ** 3 * to![key]
    return { x: mix("x"), y: mix("y") }
  })

const crossingsOf = (edges: ReadonlyArray<Edge>): Crossing[][] => {
  const rows: Crossing[][] = Array.from({ length: SIDE * ROWS_IN_PIXEL }, () => [])
  for (const [a, b] of edges) {
    const [high, low] = a.y < b.y ? [a, b] : [b, a]
    const way = a.y < b.y ? 1 : -1
    const first = Math.ceil(high.y * ROWS_IN_PIXEL - 0.5)
    for (let row = first; (row + 0.5) / ROWS_IN_PIXEL < low.y; row++) {
      const share = ((row + 0.5) / ROWS_IN_PIXEL - high.y) / (low.y - high.y)
      rows[row]!.push({ x: high.x + share * (low.x - high.x), way })
    }
  }
  return rows
}

const paintRow = (
  picture: Float64Array,
  start: number,
  crossings: ReadonlyArray<Crossing>
): void => {
  const inOrder = crossings.toSorted((a, b) => a.x - b.x)
  let winding = 0
  inOrder.forEach(({ x, way }, i) => {
    winding += way
    const next = inOrder[i + 1]
    if (winding !== 0 && next) paintSpan(picture, start, x, next.x)
  })
}

const paintSpan = (picture: Float64Array, start: number, from: number, to: number): void => {
  for (let i = Math.max(0, Math.floor(from)); i < Math.min(SIDE, to); i++) {
    const part = Math.min(to, i + 1) - Math.max(from, i)
    picture[start + i] = picture[start + i]! + part / ROWS_IN_PIXEL
  }
}

const blurred = (picture: Float64Array, by: number): Float64Array => {
  const reach = Math.ceil(3 * by * PER_UNIT)
  const shares = Array.from({ length: 2 * reach + 1 }, (_, i) =>
    Math.exp(-((i - reach) ** 2) / (2 * (by * PER_UNIT) ** 2))
  )
  const all = shares.reduce((sum, v) => sum + v, 0)
  const spread = (from: Float64Array, step: number): Float64Array => {
    const to = new Float64Array(from.length)
    from.forEach((v, i) => {
      if (v === 0) return
      const place = Math.floor(i / step) % SIDE
      const last = Math.min(reach, SIDE - 1 - place)
      for (let k = Math.max(-reach, -place); k <= last; k++)
        to[i + k * step] = to[i + k * step]! + (v * shares[k + reach]!) / all
    })
    return to
  }
  return spread(spread(picture, 1), SIDE)
}

const centerOf = (picture: Float64Array, ink: number): Point => {
  let [x, y] = [0, 0]
  picture.forEach((v, i) => {
    x += v * ((i % SIDE) + 0.5)
    y += v * (Math.floor(i / SIDE) + 0.5)
  })
  return { x: x / ink / PER_UNIT - MARGIN, y: y / ink / PER_UNIT - MARGIN }
}

const hullAreaOf = (layers: Layers): number => {
  const points = layers
    .flatMap(contoursOf)
    .flat()
    .toSorted((a, b) => a.x - b.x || a.y - b.y)
  const ring = [...chainOf(points), ...chainOf(points.toReversed())]
  return Math.abs(
    ring.reduce((sum, p, i) => {
      const next = ring[(i + 1) % ring.length]!
      return sum + (p.x * next.y - p.y * next.x) / 2
    }, 0)
  )
}

const chainOf = (points: ReadonlyArray<Point>): Point[] => {
  const chain: Point[] = []
  for (const p of points) {
    while (chain.length > 1 && !turnsLeft(chain.at(-2)!, chain.at(-1)!, p)) chain.pop()
    chain.push(p)
  }
  return chain.slice(0, -1)
}

const turnsLeft = (a: Point, b: Point, c: Point): boolean =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0
