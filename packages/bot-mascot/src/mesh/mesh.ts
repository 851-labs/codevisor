import type { Point } from "../geometry/math.js"
import { earsOf, whole } from "./ears.js"
import type { Cut } from "./ears.js"
import type { Region } from "./shapes.js"

export interface Layer {
  readonly stops: readonly [number, number]
  readonly corners: number[]
  readonly triangles: number[]
}
const UNIT = 10

export class Mesh {
  private readonly corners: number[] = []
  private readonly triangles: number[] = []
  private readonly known = new Map<string, number>()

  layer(stops: readonly [number, number]): Layer[] {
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
    for (const { ring, made } of whole(region, cuts)) {
      for (const [a, b, c] of earsOf(ring)) {
        const points = [ring[a]!, ring[b]!, ring[c]!] as const
        const isInner = (i: number, j: number): boolean => {
          const isSide = (i + 1) % ring.length === j
          return !isSide || made.some((cut) => cut(ring[i]!) < 0.02 && cut(ring[j]!) < 0.02)
        }
        this.triangle(points, points.map(share), [isInner(a, b), isInner(b, c), isInner(c, a)])
      }
    }
  }
}
