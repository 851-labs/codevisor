import type { Command, Point } from "../source/polygon.ts"

export type Affine = readonly [number, number, number, number, number, number]
export const SAME: Affine = [1, 0, 0, 1, 0, 0]

export const moved = ([a, b, c, d, e, f]: Affine, p: Point): Point => ({
  x: a * p.x + c * p.y + e,
  y: b * p.x + d * p.y + f
})

export const after = (outer: Affine, inner: Affine): Affine => {
  const [a, b] = [outer[0], outer[1]]
  const [c, d] = [outer[2], outer[3]]
  const end = moved(outer, { x: inner[4], y: inner[5] })
  return [
    a * inner[0] + c * inner[1],
    b * inner[0] + d * inner[1],
    a * inner[2] + c * inner[3],
    b * inner[2] + d * inner[3],
    end.x,
    end.y
  ]
}

export const inverse = ([a, b, c, d, e, f]: Affine): Affine => {
  const area = a * d - b * c
  return [d / area, -b / area, -c / area, a / area, (c * f - d * e) / area, (b * e - a * f) / area]
}

export const movedPath = (
  transform: Affine,
  commands: ReadonlyArray<Command>
): ReadonlyArray<Command> =>
  commands.map(({ letter, points }) => ({ letter, points: points.map((p) => moved(transform, p)) }))

export const readTransform = (source = ""): Affine =>
  Array.from(source.matchAll(/(\w+)\s*\(([^)]*)\)/g)).reduce<Affine>(
    (sum, [, name, values]) => after(sum, step(name!, values!.match(/[-+\d.eE]+/g)!.map(Number))),
    SAME
  )

const step = (name: string, values: number[]): Affine => {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = values
  if (name === "matrix") return [a, b, c, d, e, f]
  if (name === "translate") return [1, 0, 0, 1, a, b]
  if (name === "scale") return [a, 0, 0, values[1] ?? a, 0, 0]
  if (name === "skewX") return [1, 0, Math.tan(radians(a)), 1, 0, 0]
  if (name === "skewY") return [1, Math.tan(radians(a)), 0, 1, 0, 0]
  const [cos, sin] = [Math.cos(radians(a)), Math.sin(radians(a))]
  const turned: Affine = [cos, sin, -sin, cos, 0, 0]
  return after(after([1, 0, 0, 1, b, c], turned), [1, 0, 0, 1, -b, -c])
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180
