import { at, signedArea } from "./polygon.ts"
import type { Command, Corner } from "./polygon.ts"
import { circle } from "./shapes.ts"
import { grow, shrink, strokeOpen } from "./stroke.ts"
import type { StrokeEnds } from "./stroke.ts"

export interface Shape {
  readonly corners: ReadonlyArray<Corner>
  readonly hole: boolean
}

export type Tone = "primary" | "secondary"

export interface Layer {
  readonly name: string
  readonly tone: Tone
  readonly shapes: ReadonlyArray<Shape>
  readonly finish?: (commands: ReadonlyArray<Command>) => ReadonlyArray<Command>
}

export interface LineStyle extends StrokeEnds {
  readonly width?: number
}

export interface Pen {
  readonly stroke: number
  readonly extra: number
  line(points: ReadonlyArray<Corner>, style?: LineStyle): Shape[]
  ring(polygon: ReadonlyArray<Corner>, style?: LineStyle): Shape[]
  solid(polygon: ReadonlyArray<Corner>): Shape[]
  mass(polygon: ReadonlyArray<Corner>): Shape[]
  plain(polygon: ReadonlyArray<Corner>): Shape[]
  dot(x: number, y: number, r: number): Shape[]
  bead(x: number, y: number, r: number): Shape[]
}

export const REGULAR_STROKE = 1.1

export const penOf = (stroke: number): Pen => {
  const half = stroke / 2
  const extra = (stroke - REGULAR_STROKE) / 2
  const halfOf = (style: LineStyle): number => half * (style.width ?? 1)
  return {
    stroke,
    extra,
    line: (points, style = {}) => [ink(strokeOpen(points, halfOf(style), style))],
    ring: (polygon, style = {}) => [
      ink(grow(polygon, halfOf(style))),
      hole(shrink(polygon, halfOf(style)))
    ],
    solid: (polygon) => [ink(grow(polygon, half))],
    mass: (polygon) => [ink(grow(polygon, extra))],
    plain: (polygon) => [ink(polygon)],
    dot: (x, y, r) => [ink(circle(x, y, r + extra * 0.7))],
    bead: (x, y, r) => [ink(beadOf(x, y, r + extra * 0.7))]
  }
}

const BEAD_ROUND = 0.96

const beadOf = (x: number, y: number, r: number): Corner[] => {
  const round = r * BEAD_ROUND
  return [
    at(x - r, y - r, round),
    at(x + r, y - r, round),
    at(x + r, y + r, round),
    at(x - r, y + r, round)
  ]
}

export const cut = (shapes: ReadonlyArray<Shape>): Shape[] =>
  shapes.map((s) => (s.hole ? ink(s.corners) : hole(s.corners)))

export const primary = (name: string, ...shapes: Shape[][]): Layer => ({
  name,
  tone: "primary",
  shapes: shapes.flat()
})
export const secondary = (name: string, ...shapes: Shape[][]): Layer => ({
  name,
  tone: "secondary",
  shapes: shapes.flat()
})

const ink = (corners: ReadonlyArray<Corner>): Shape => ({
  corners: turned(corners, 1),
  hole: false
})
const hole = (corners: ReadonlyArray<Corner>): Shape => ({
  corners: turned(corners, -1),
  hole: true
})
const turned = (corners: ReadonlyArray<Corner>, way: number): ReadonlyArray<Corner> =>
  Math.sign(signedArea(corners)) === way ? corners : corners.toReversed()
