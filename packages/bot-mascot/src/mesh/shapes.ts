import ClipperLib from "clipper-lib"

import type { Point } from "../geometry/math.js"
import { length } from "./steady.js"
import { after, ellipse, everyElement, moved, readPath, readTransform } from "./svg.js"
import type { Affine, Element, Line } from "./svg.js"

const { Clipper, ClipperOffset, ClipType, EndType, JoinType, PolyFillType, PolyType } = ClipperLib
export type Region = ClipperLib.Paths
export const FINE = 1000

export interface Stop {
  readonly at: number
  readonly ink: number
}
export type Paint =
  | { readonly kind: "flat"; readonly ink: number }
  | { readonly kind: "fade"; readonly from: Point; readonly to: Point; readonly stops: Stop[] }
  | { readonly kind: "round"; readonly place: Affine; readonly stops: Stop[] }
  | { readonly kind: "soft"; readonly place: Affine; readonly blur: number; readonly ink: number }
export interface Shape {
  readonly paint: Paint
  readonly region: () => Region
}
interface Around {
  readonly place: Affine
  readonly alpha: number
  readonly style: Readonly<Record<string, string>>
  readonly within: ReadonlyArray<() => Region>
}
type Named = ReadonlyMap<string, Element>

const INHERITED = ["fill", "stroke", "fill-opacity", "stroke-opacity", "stroke-width"]
const HIDDEN = new Set(["defs", "clipPath", "mask", "linearGradient", "radialGradient", "filter"])

export const namesOf = (svg: Element): Named =>
  new Map(
    everyElement(svg).flatMap((one) => (one.attributes["id"] ? [[one.attributes["id"], one]] : []))
  )

export const shapesOf = (element: Element, named: Named, place: Affine): Shape[] =>
  walk(element, named, { place, alpha: 1, style: {}, within: [] })

const linkOf = (said?: string): string | undefined => said?.match(/url\(#([^)]+)\)/)?.[1]

const walk = (element: Element, named: Named, around: Around): Shape[] => {
  if (HIDDEN.has(element.tag)) return []
  const said = element.attributes
  const place = after(around.place, readTransform(said["transform"]))
  const style = Object.fromEntries(
    INHERITED.flatMap((name) => {
      const value = said[name] ?? around.style[name]
      return value === undefined ? [] : [[name, value]]
    })
  )
  const [clip, mask] = [linkOf(said["clip-path"]), linkOf(said["mask"])]
  const within = [
    ...around.within,
    ...(clip ? [once(() => clipOf(named.get(clip)!, place))] : []),
    ...(mask ? [once(() => maskOf(named.get(mask)!, named, place))] : [])
  ]
  const here = { place, alpha: around.alpha * Number(said["opacity"] ?? 1), style, within }
  return [
    ...painted(element, named, here),
    ...element.children.flatMap((one) => walk(one, named, here))
  ]
}

const once = <T>(make: () => T): (() => T) => {
  let made: T | undefined
  return () => (made ??= make())
}

const linesOf = ({ tag, attributes }: Element): Line[] => {
  const n = (name: string): number => Number(attributes[name] ?? 0)
  if (tag === "path") return readPath(attributes["d"]!)
  if (tag === "circle")
    return [{ points: ellipse(n("cx"), n("cy"), n("r"), n("r")), isClosed: true }]
  if (tag === "ellipse")
    return [{ points: ellipse(n("cx"), n("cy"), n("rx"), n("ry")), isClosed: true }]
  if (tag !== "rect") return []
  const [x, y, w, h, r] = [n("x"), n("y"), n("width"), n("height"), n("rx")]
  const sides = `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
  return readPath(r ? sides : `M${x} ${y}H${x + w}V${y + h}H${x}Z`)
}

const toPath = (points: ReadonlyArray<Point>): ClipperLib.Path =>
  points.map(([x, y]) => ({ X: Math.round(x * FINE), Y: Math.round(y * FINE) }))

const combined = (
  kind: ClipperLib.ClipType,
  a: Region,
  b: Region,
  rule = PolyFillType.pftNonZero
): Region => {
  const [clipper, out] = [new Clipper(), [] as Region]
  if (a.length) clipper.AddPaths(a, PolyType.ptSubject, true)
  if (b.length) clipper.AddPaths(b, PolyType.ptClip, true)
  clipper.Execute(kind, out, rule, PolyFillType.pftNonZero)
  return out
}
export const both = (a: Region, b: Region): Region => combined(ClipType.ctIntersection, a, b)
const joined = (a: Region, b: Region): Region => combined(ClipType.ctUnion, a, b)
const without = (a: Region, b: Region): Region => combined(ClipType.ctDifference, a, b)

const filled = (element: Element, place: Affine): Region => {
  const rule =
    element.attributes["fill-rule"] === "evenodd"
      ? PolyFillType.pftEvenOdd
      : PolyFillType.pftNonZero
  const rings = linesOf(element).map(({ points }) => toPath(points.map((p) => moved(place, p))))
  return combined(ClipType.ctUnion, rings, [], rule)
}

const edged = (element: Element, place: Affine, width: number, isUnder: boolean): Region => {
  const { attributes } = element
  const offset = new ClipperOffset(4, 0.02 * FINE)
  const join = attributes["stroke-linejoin"] === "round" ? JoinType.jtRound : JoinType.jtMiter
  const open = attributes["stroke-linecap"] === "round" ? EndType.etOpenRound : EndType.etOpenButt
  const grow = Math.sqrt(Math.abs(place[0] * place[3] - place[1] * place[2]))
  for (const { points, isClosed } of dashed(linesOf(element), attributes["stroke-dasharray"])) {
    const closed = isUnder ? EndType.etClosedPolygon : EndType.etClosedLine
    const end = isClosed ? closed : open
    const path = Clipper.CleanPolygon(
      toPath(points.map((p) => moved(place, p))),
      isClosed ? 0.02 * FINE : 0
    )
    if (end === EndType.etClosedPolygon && !Clipper.Orientation(path)) path.reverse()
    offset.AddPath(path.length ? path : toPath(points.map((p) => moved(place, p))), join, end)
  }
  const out: Region = []
  offset.Execute(out, (width / 2) * grow * FINE)
  return combined(ClipType.ctUnion, out, [])
}

const dashed = (lines: Line[], said?: string): Line[] => {
  if (!said) return lines
  const [on, off] = said.split(/[\s,]+/).map(Number) as [number, number]
  return lines.flatMap(({ points, isClosed }) => {
    const all = isClosed ? [...points, points[0]!] : points
    const pieces: Point[][] = [[all[0]!]]
    let [left, draws] = [on, true]
    for (let i = 1, from = all[0]!; i < all.length;) {
      const to = all[i]!
      const way = length(to[0] - from[0], to[1] - from[1])
      const step = Math.min(left, way)
      const at: Point = way
        ? [from[0] + ((to[0] - from[0]) * step) / way, from[1] + ((to[1] - from[1]) * step) / way]
        : to
      if (draws) pieces.at(-1)!.push(at)
      left -= step
      from = at
      if (step === way) i++
      if (left > 1e-9) continue
      draws = !draws
      left = draws ? on : off
      if (draws) pieces.push([at])
    }
    return pieces
      .filter((piece) => piece.length > 1)
      .map((piece) => ({ points: piece, isClosed: false }))
  })
}

const clipOf = (clip: Element, place: Affine): Region =>
  clip.children
    .map((one) => filled(one, after(place, readTransform(one.attributes["transform"]))))
    .reduce(joined, [])

const maskOf = (mask: Element, named: Named, place: Affine): Region =>
  mask.children
    .flatMap((one) => walk(one, named, { place, alpha: 1, style: {}, within: [] }))
    .reduce<Region>((lit, { paint, region }) => {
      if (paint.kind !== "flat") throw new Error("a mask with a fade")
      return paint.ink >>> 8 > 0x7fffff ? joined(lit, region()) : without(lit, region())
    }, [])

const painted = (element: Element, named: Named, here: Around): Shape[] => {
  const lines = linesOf(element)
  if (!lines.length) return []
  const { place, style } = here
  const said = element.attributes
  const inside = (region: () => Region): (() => Region) =>
    once(() => here.within.reduce((left, one) => both(left, one()), region()))
  const fill = style["fill"] ?? "#000"
  const isUnder = said["paint-order"] === "stroke" && !!said["stroke"]
  const width = Number(style["stroke-width"] ?? 1)
  const all: (Shape | undefined)[] = [
    fill === "none" ? undefined : fillOf(element, fill, named, here, inside),
    !style["stroke"] || style["stroke"] === "none"
      ? undefined
      : {
          paint: paintOf(
            style["stroke"],
            Number(style["stroke-opacity"] ?? 1) * here.alpha,
            lines,
            named,
            place
          ),
          region: inside(() => edged(element, place, width, isUnder))
        }
  ]
  return (isUnder ? all.toReversed() : all).filter((one) => !!one)
}

const fillOf = (
  element: Element,
  fill: string,
  named: Named,
  here: Around,
  inside: (region: () => Region) => () => Region
): Shape => {
  const alpha = Number(here.style["fill-opacity"] ?? 1) * here.alpha
  const blur = linkOf(element.attributes["filter"])
  if (!blur)
    return {
      paint: paintOf(fill, alpha, linesOf(element), named, here.place),
      region: inside(() => filled(element, here.place))
    }
  const [cx, cy, rx, ry] = ["cx", "cy", "rx", "ry"].map((name) =>
    Number(element.attributes[name])
  ) as [number, number, number, number]
  const size = Number(named.get(blur)!.children[0]!.attributes["stdDeviation"])
  const place = after(here.place, [rx, 0, 0, ry, cx, cy])
  return {
    paint: { kind: "soft", place, blur: size, ink: inkOf(fill, alpha) },
    region: inside(() => [])
  }
}

const paintOf = (
  said: string,
  alpha: number,
  lines: Line[],
  named: Named,
  place: Affine
): Paint => {
  const link = linkOf(said)
  if (!link) return { kind: "flat", ink: inkOf(said, alpha) }
  const { tag, attributes, children } = named.get(link)!
  const stops = children.map((one): Stop => ({
    at: share(one.attributes["offset"]!),
    ink: inkOf(one.attributes["stop-color"]!, alpha * Number(one.attributes["stop-opacity"] ?? 1))
  }))
  const points = lines.flatMap((line) => line.points)
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)]
  const [x, y] = [Math.min(...xs), Math.min(...ys)]
  const isOfBox = attributes["gradientUnits"] !== "userSpaceOnUse"
  const box: Affine = isOfBox ? [Math.max(...xs) - x, 0, 0, Math.max(...ys) - y, x, y] : SAME_BOX
  const n = (name: string, rest: string): number => share(attributes[name] ?? rest)
  const whole = after(place, box)
  if (tag === "radialGradient")
    return {
      kind: "round",
      place: after(whole, [n("r", ".5"), 0, 0, n("r", ".5"), n("cx", ".5"), n("cy", ".5")]),
      stops
    }
  const [from, to]: [Point, Point] = [
    [n("x1", "0"), n("y1", "0")],
    [n("x2", "1"), n("y2", "0")]
  ]
  return { kind: "fade", ...acrossLines(whole, from, to), stops }
}
const SAME_BOX: Affine = [1, 0, 0, 1, 0, 0]
const share = (said: string): number =>
  said.endsWith("%") ? Number.parseFloat(said) / 100 : Number(said)

const acrossLines = (whole: Affine, from: Point, to: Point): { from: Point; to: Point } => {
  const [a, b, c, d] = whole
  const area = a * d - b * c
  const way: Point = [to[0] - from[0], to[1] - from[1]]
  const square = way[0] * way[0] + way[1] * way[1]
  const slope: Point = [
    (d * way[0] - b * way[1]) / area / square,
    (a * way[1] - c * way[0]) / area / square
  ]
  const steep = slope[0] * slope[0] + slope[1] * slope[1]
  const start = moved(whole, from)
  return { from: start, to: [start[0] + slope[0] / steep, start[1] + slope[1] / steep] }
}

const inkOf = (said: string, alpha: number): number => {
  const values = said
    .match(/^rgba\(([^)]*)\)/)?.[1]
    ?.split(",")
    .map(Number)
  const digits = said.slice(1)
  const long = digits.length < 6 ? Array.from(digits, (d) => d + d).join("") : digits
  if (!values && !/^#[\da-f]{6}$/i.test(`#${long}`)) throw new Error(`no such color: ${said}`)
  const rgb = values
    ? values[0]! * 65536 + values[1]! * 256 + values[2]!
    : Number.parseInt(long, 16)
  return rgb * 256 + Math.round(Math.min(1, alpha * (values?.[3] ?? 1)) * 255)
}
