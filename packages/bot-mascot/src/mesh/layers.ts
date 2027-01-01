import type { Point } from "../geometry/math.js"
import type { Cut } from "./ears.js"
import { Mesh } from "./mesh.js"
import type { Layer } from "./mesh.js"
import { oriented, slim, toPath, WIDE } from "./rings.js"
import type { Ring } from "./rings.js"
import { both } from "./shapes.js"
import type { Paint, Region, Shape } from "./shapes.js"
import { cos, exp, length, sin } from "./steady.js"
import { moved } from "./svg.js"

export interface Detail {
  readonly loose: number
  readonly steps: number
}
const MANY = 12
const turns = (i: number, steps: number): number => (i / steps) * 2 * Math.PI

export const layersOf = ({ paint, region }: Shape, { loose, steps }: Detail): Layer[] => {
  if (paint.kind === "soft") return softLayer(paint, steps)
  const rings = slim(region(), loose)
  if (!rings.length) return []
  if (paint.kind === "round") return roundLayers(rings, paint, steps)
  if (paint.kind === "fade") return fadeLayers(rings, paint, steps > MANY ? 4 : 2)
  const mesh = new Mesh()
  mesh.fill(rings, [], () => 0)
  return mesh.layer([0, 0])
}

type Of<Kind> = Extract<Paint, { readonly kind: Kind }>

const fadeLayers = (rings: Region, { from, to, stops }: Of<"fade">, bands: number): Layer[] => {
  const [x, y] = [to[0] - from[0], to[1] - from[1]]
  const way = length(x, y)
  const along = (p: Point): number => ((p[0] - from[0]) * x + (p[1] - from[1]) * y) / (way * way)
  const beside = (at: number, side: number): Point => [
    from[0] + x * at - (y / way) * side,
    from[1] + y * at + (x / way) * side
  ]
  const lineAt =
    (at: number): Cut =>
    (p) =>
      Math.abs(along(p) - at) * way
  return stops.slice(1).flatMap((stop, i) => {
    const before = stops[i]!
    const mesh = new Mesh()
    for (let n = 0; n < bands; n++) {
      const [low, high] = [n / bands, (n + 1) / bands].map(
        (t) => before.at + (stop.at - before.at) * t
      ) as [number, number]
      const first = i === 0 && n === 0 ? low - WIDE : low
      const final = i === stops.length - 2 && n === bands - 1 ? high + WIDE : high
      const strip: Ring = [
        beside(first, WIDE),
        beside(first, -WIDE),
        beside(final, -WIDE),
        beside(final, WIDE)
      ]
      mesh.fill(
        both(rings, [toPath(strip)]),
        [lineAt(low), lineAt(high)],
        (p) => (along(p) - before.at) / (stop.at - before.at)
      )
    }
    return mesh.layer([i, i + 1])
  })
}

const BEYOND = 20
const roundLayers = (rings: Region, { place, stops }: Of<"round">, steps: number): Layer[] => {
  const [a, b, c, d, e, f] = place
  const area = a * d - b * c
  const far = ([x, y]: Point): number =>
    length((d * (x - e) - c * (y - f)) / area, (a * (y - f) - b * (x - e)) / area)
  const at = (r: number, n: number): Point =>
    moved(place, [r * cos(turns(n, steps)), r * sin(turns(n, steps))])
  return stops.slice(1).flatMap((stop, i) => {
    const before = stops[i]!
    const outer = i === stops.length - 2 ? BEYOND : stop.at
    const mesh = new Mesh()
    for (let n = 0; n < steps; n++) {
      const inside = before.at ? [at(before.at, n + 1), at(before.at, n)] : [at(0, 0)]
      const wedge = [at(outer, n), at(outer, n + 1), ...inside]
      mesh.fill(
        both(rings, [oriented(toPath(wedge))]),
        wedge.map((p, k) => lineThrough(p, wedge[(k + 1) % wedge.length]!)),
        (p) => (far(p) - before.at) / (stop.at - before.at)
      )
    }
    return mesh.layer([i, i + 1])
  })
}

const lineThrough =
  (a: Point, b: Point): Cut =>
  (p) =>
    Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) /
    length(b[0] - a[0], b[1] - a[1])

const softLayer = ({ place, blur }: Of<"soft">, steps: number): Layer[] => {
  const [rx, ry] = [length(place[0], place[1]), length(place[2], place[3])]
  const rings = steps > MANY ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1]
  const mesh = new Mesh()
  const reach = (r: number, side: number): number => (r * (side + 2 * blur)) / side
  const at = (ring: number, n: number): Point => {
    const angle = turns(n, steps)
    return moved(place, [reach(ring, rx) * cos(angle), reach(ring, ry) * sin(angle)])
  }
  const light = (ring: number): number => 1 - coverage(ring, rx, ry, blur)
  rings.slice(1).forEach((outer, i) => {
    const inner = rings[i]!
    for (let n = 0; n < steps; n++) {
      const [a, b, c, d] = [at(inner, n), at(outer, n), at(outer, n + 1), at(inner, n + 1)]
      mesh.triangle([a, b, c], [light(inner), light(outer), light(outer)], [true, outer < 1, true])
      if (inner)
        mesh.triangle([a, c, d], [light(inner), light(outer), light(inner)], [true, true, true])
    }
  })
  return mesh.layer([0, -1])
}

const coverage = (ring: number, rx: number, ry: number, blur: number): number => {
  if (ring === 1) return 0
  const x = ring * (rx + 2 * blur)
  let [sum, all] = [0, 0]
  for (let u = -3; u <= 3; u += 0.25)
    for (let v = -3; v <= 3; v += 0.25) {
      const weight = exp(-(u * u + v * v) / 2)
      all += weight
      if (length((x + u * blur) / rx, (v * blur) / ry) <= 1) sum += weight
    }
  return sum / all
}
