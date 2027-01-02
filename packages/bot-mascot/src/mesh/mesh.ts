import type { Point } from "../geometry/math.js"
import { fansOf } from "./fans.js"
import type { Cut, Fan } from "./fans.js"
import type { Region } from "./shapes.js"
import { length } from "./steady.js"

export interface Layer {
  readonly stops: readonly [number, number]
  readonly corners: number[]
  readonly triangles: number[]
}
const UNIT = 10
const MOST_CORNERS = 256

export class Mesh {
  private readonly corners: number[] = []
  private readonly triangles: number[] = []
  private readonly known = new Map<string, number>()
  private readonly fans: (Fan & { readonly share: (p: Point) => number })[] = []

  layer(stops: readonly [number, number]): Layer[] {
    this.spread()
    if (this.corners.length / 3 > MOST_CORNERS) throw new Error("too many corners in one layer")
    return this.triangles.length
      ? [{ stops, corners: this.corners, triangles: this.triangles }]
      : []
  }

  private corner([x, y]: Point, share: number): number {
    const at = [
      Math.round(x * UNIT),
      Math.round(y * UNIT),
      Math.round(Math.min(1, Math.max(0, share)) * 255)
    ]
    const key = at.join()
    const known = this.known.get(key)
    if (known !== undefined) return known
    this.known.set(key, this.corners.length / 3)
    this.corners.push(...at)
    return this.corners.length / 3 - 1
  }

  triangle(
    points: readonly [Point, Point, Point],
    shares: readonly number[],
    inner: readonly boolean[]
  ): void {
    const at = points.map((p, i) => this.corner(p, shares[i]!)) as [number, number, number]
    if (new Set(at).size < 3) return
    const flags = inner.reduce((sum, is, i) => sum + (is ? 1 << i : 0), 0)
    this.triangles.push(...at, flags)
  }

  fill(region: Region, cuts: ReadonlyArray<Cut>, share: (p: Point) => number): void {
    this.fans.push(...fansOf(region, cuts).map((fan) => ({ ...fan, share })))
  }

  private spread(): void {
    const all = this.fans.flatMap(({ ring }) => ring)
    for (const { ring, middle, cuts, share } of this.fans) {
      const isCut = (p: Point, q: Point): boolean =>
        cuts.some((cut) => cut(p) < NEAR && cut(q) < NEAR)
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length]!
        const along = isCut(p, q) ? [p, ...between(p, q, all), q] : [p, q]
        along.slice(1).forEach((to, n) => {
          const points = [along[n]!, to, middle] as const
          this.triangle(points, points.map(share), [isCut(p, q), true, true])
        })
      })
    }
  }
}

const NEAR = 0.02
const between = (p: Point, q: Point, all: ReadonlyArray<Point>): Point[] => {
  const way = length(q[0] - p[0], q[1] - p[1])
  const at = ([x, y]: Point): number =>
    ((x - p[0]) * (q[0] - p[0]) + (y - p[1]) * (q[1] - p[1])) / way
  const off = ([x, y]: Point): number =>
    Math.abs((x - p[0]) * (q[1] - p[1]) - (y - p[1]) * (q[0] - p[0])) / way
  return all
    .filter((one) => at(one) > 0.1 && at(one) < way - 0.1 && off(one) < NEAR)
    .toSorted((a, b) => at(a) - at(b))
    .filter((one, i, some) => !i || at(one) - at(some[i - 1]!) > 0.1)
}
