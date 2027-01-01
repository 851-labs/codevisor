import ClipperLib from "clipper-lib"

import type { Point } from "../geometry/math.js"
import { gap, ringOf, WIDE } from "./rings.js"
import type { Ring } from "./rings.js"
import { both, FINE } from "./shapes.js"
import type { Region } from "./shapes.js"

export type Cut = (p: Point) => number

export const whole = (
  region: Region,
  cuts: ReadonlyArray<Cut>
): { ring: Ring; made: ReadonlyArray<Cut> }[] => {
  const tree = new ClipperLib.PolyTree()
  const clipper = new ClipperLib.Clipper()
  clipper.AddPaths(region, ClipperLib.PolyType.ptSubject, true)
  clipper.Execute(
    ClipperLib.ClipType.ctUnion,
    tree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  )
  return ClipperLib.JS.PolyTreeToExPolygons(tree).flatMap(
    ({ outer, holes }: { outer: ClipperLib.Path; holes: Region }) => {
      if (!holes.length) return [{ ring: cleaned(ringOf(outer)), made: cuts }]
      const xs = holes[0]!.map(({ X }) => X)
      const middle = Math.round((Math.min(...xs) + Math.max(...xs)) / 2)
      const far = WIDE * FINE
      const halves = [
        [-far, middle],
        [middle, far]
      ].map(([l, r]) => [
        { X: l!, Y: -far },
        { X: r!, Y: -far },
        { X: r!, Y: far },
        { X: l!, Y: far }
      ])
      const cut: Cut = ([x]) => Math.abs(x - middle / FINE)
      return halves.flatMap((half) => whole(both([outer, ...holes], [half]), [...cuts, cut]))
    }
  )
}

const cleaned = (ring: Ring): Ring => {
  const apart = ring.filter((p, i) => gap(p, ring[(i + 1) % ring.length]!) > 0.03)
  return area(apart) < 0 ? apart.toReversed() : apart
}
const area = (ring: Ring): number =>
  ring.reduce(
    (sum, [x, y], i) =>
      sum + x * ring[(i + 1) % ring.length]![1] - y * ring[(i + 1) % ring.length]![0],
    0
  ) / 2
const turn = (a: Point, b: Point, c: Point): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

export const earsOf = (ring: Ring): [number, number, number][] => {
  const left = ring.map((_, i) => i)
  const out: [number, number, number][] = []
  while (left.length > 3) {
    let [best, length] = [-1, Number.POSITIVE_INFINITY]
    for (let i = 0; i < left.length; i++) {
      const [a, b, c] = [left.at(i - 1)!, left[i]!, left[(i + 1) % left.length]!]
      const [p, q, r] = [ring[a]!, ring[b]!, ring[c]!]
      const way = gap(p, r)
      if (way >= length || turn(p, q, r) <= 1e-9) continue
      const isClear = left.every((n) => {
        if (n === a || n === b || n === c) return true
        const s = ring[n]!
        return turn(p, q, s) < 0 || turn(q, r, s) < 0 || turn(r, p, s) < 0
      })
      if (isClear) [best, length] = [i, way]
    }
    if (best < 0)
      best = left.findIndex(
        (_, i) =>
          turn(ring[left.at(i - 1)!]!, ring[left[i]!]!, ring[left[(i + 1) % left.length]!]!) <= 1e-9
      )
    if (best < 0) break
    out.push([left.at(best - 1)!, left[best]!, left[(best + 1) % left.length]!])
    left.splice(best, 1)
  }
  if (left.length === 3) out.push(left as [number, number, number])
  return out.filter(([a, b, c]) => turn(ring[a]!, ring[b]!, ring[c]!) > 1e-9)
}
