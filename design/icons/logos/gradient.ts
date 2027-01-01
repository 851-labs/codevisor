import type { Point } from "../source/polygon.ts"
import { after, inverse, moved, readTransform } from "./affine.ts"
import type { Affine } from "./affine.ts"
import { fraction, inkOf, channels, readColor } from "./color.ts"
import { readDeclarations } from "./style.ts"
import type { Element } from "./xml.ts"

export interface Stop {
  readonly at: number
  readonly ink: number
  readonly alpha: number
}
export interface Gradient {
  readonly stops: ReadonlyArray<Stop>
  readonly from: Point
  readonly to: Point
  readonly aside?: Point
}
export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export const linkOf = ({ attributes }: Element): string | undefined =>
  (attributes["xlink:href"] ?? attributes["href"])?.replace(/^#/, "")

export const readGradient = (
  element: Element,
  named: ReadonlyMap<string, Element>,
  box: Box,
  place: Affine
): Gradient => {
  const family = [element]
  for (let link = linkOf(element); link && named.has(link); link = linkOf(family.at(-1)!))
    family.push(named.get(link)!)
  const said = (name: string): string | undefined =>
    family.map(({ attributes }) => attributes[name]).find((value) => value !== undefined)
  const isOfBox = said("gradientUnits") !== "userSpaceOnUse"
  const units: Affine = isOfBox ? [box.width, 0, 0, box.height, box.x, box.y] : [1, 0, 0, 1, 0, 0]
  const whole = after(after(place, units), readTransform(said("gradientTransform")))
  const length = (name: string, rest: string): number => {
    const text = said(name) ?? rest
    return text.endsWith("%") && !isOfBox ? fraction(text) * 32 : fraction(text)
  }
  const stops = readStops(family.find((one) => one.children.some((c) => c.tag === "stop"))!)
  if (element.tag === "radialGradient") {
    const radius = length("r", "50%")
    const round = after(whole, [radius, 0, 0, radius, length("cx", "50%"), length("cy", "50%")])
    const [from, to, aside] = [
      [0, 0],
      [1, 0],
      [0, 1]
    ].map(([x, y]) => moved(round, { x: x!, y: y! }))
    return { stops, from: from!, to: to!, aside: aside! }
  }
  const from = { x: length("x1", "0%"), y: length("y1", "0%") }
  const to = { x: length("x2", "100%"), y: length("y2", "0%") }
  return { stops, ...acrossLines(whole, from, to) }
}

const acrossLines = (whole: Affine, from: Point, to: Point): { from: Point; to: Point } => {
  const way = { x: to.x - from.x, y: to.y - from.y }
  const square = way.x ** 2 + way.y ** 2
  const start = moved(whole, from)
  if (!square) return { from: start, to: start }
  const [a, b, c, d] = inverse(whole)
  const slope = { x: (a * way.x + b * way.y) / square, y: (c * way.x + d * way.y) / square }
  const steep = slope.x ** 2 + slope.y ** 2
  return { from: start, to: { x: start.x + slope.x / steep, y: start.y + slope.y / steep } }
}

const readStops = (element: Element): Stop[] =>
  element.children
    .filter((child) => child.tag === "stop")
    .map(({ attributes }) => {
      const said = { ...attributes, ...readDeclarations(attributes["style"] ?? "") }
      const color = readColor(said["stop-color"] ?? "#000") ?? { ink: 0, alpha: 0 }
      const at = Math.min(1, Math.max(0, fraction(said["offset"] ?? "0")))
      return { at, ink: color.ink, alpha: color.alpha * fraction(said["stop-opacity"] ?? "1") }
    })

export const colorAt = ({ stops }: Pick<Gradient, "stops">, at: number): Stop => {
  const next = stops.findIndex((stop) => stop.at > at)
  if (next === 0) return { ...stops[0]!, at }
  if (next < 0) return { ...stops.at(-1)!, at }
  const [a, b] = [stops[next - 1]!, stops[next]!]
  const share = (at - a.at) / (b.at - a.at)
  const mix = (x: number, y: number): number => x + (y - x) * share
  const [from, to] = [channels(a.ink), channels(b.ink)]
  return { at, ink: inkOf(from.map((v, i) => mix(v, to[i]!))), alpha: mix(a.alpha, b.alpha) }
}

export const MOST_STOPS = 8

export const fewer = (stops: ReadonlyArray<Stop>): ReadonlyArray<Stop> => {
  if (stops.length <= MOST_STOPS) return stops
  const losses = stops.slice(1, -1).map((_, i) => lossOf(stops, i + 1))
  const least = losses.indexOf(Math.min(...losses)) + 1
  return fewer(stops.filter((_, i) => i !== least))
}

const lossOf = (stops: ReadonlyArray<Stop>, i: number): number => {
  const stop = stops[i]!
  const without = colorAt({ stops: [stops[i - 1]!, stops[i + 1]!] }, stop.at)
  const [said, mixed] = [channels(stop.ink), channels(without.ink)]
  return (
    Math.hypot(...said.map((v, n) => v - mixed[n]!), (stop.alpha - without.alpha) * 255) *
    (stops[i + 1]!.at - stops[i - 1]!.at)
  )
}
