import type { Command, Point } from "../source/polygon.ts"
import { moved } from "./affine.ts"
import type { Affine } from "./affine.ts"

export const arc = (from: Point, values: ReadonlyArray<number>, to: Point): Command[] => {
  const [rx = 0, ry = 0, turn = 0, isLarge = 0, isClockwise = 0] = values.map(Math.abs)
  if (!rx || !ry) return [{ letter: "L", points: [to] }]
  if (from.x === to.x && from.y === to.y) return []
  const angle = (Math.sign(values[2] ?? 0) * turn * Math.PI) / 180
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  const half = { x: (from.x - to.x) / 2, y: (from.y - to.y) / 2 }
  const p = { x: (cos * half.x + sin * half.y) / rx, y: (cos * half.y - sin * half.x) / ry }
  const reach = Math.max(1, Math.hypot(p.x, p.y))
  const far = Math.sqrt(Math.max(0, 1 / ((p.x * p.x + p.y * p.y) / reach ** 2) - 1))
  const side = isLarge === isClockwise ? -far : far
  const [x, y] = [p.x / reach, p.y / reach]
  const middle = { x: side * y, y: -side * x }
  const first = Math.atan2(y - middle.y, x - middle.x)
  let sweep = Math.atan2(-y - middle.y, -x - middle.x) - first
  if (isClockwise && sweep < 0) sweep += 2 * Math.PI
  if (!isClockwise && sweep > 0) sweep -= 2 * Math.PI
  const [a, b] = [rx * reach, ry * reach]
  const round: Affine = [cos * a, sin * a, -sin * b, cos * b, 0, 0]
  const center = moved(round, middle)
  const shift = { x: center.x + (from.x + to.x) / 2, y: center.y + (from.y + to.y) / 2 }
  const place: Affine = [cos * a, sin * a, -sin * b, cos * b, shift.x, shift.y]
  return turns(first, sweep).map((curve) => ({
    letter: "C" as const,
    points: curve.map((point) => moved(place, point))
  }))
}

const turns = (first: number, sweep: number): Point[][] => {
  const count = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-6))
  const part = sweep / count
  const reach = (4 / 3) * Math.tan(part / 4)
  return Array.from({ length: count }, (_, i) => {
    const [a, b] = [first + i * part, first + (i + 1) * part]
    const [cosA, sinA, cosB, sinB] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)]
    return [
      { x: cosA - reach * sinA, y: sinA + reach * cosA },
      { x: cosB + reach * sinB, y: sinB - reach * cosB },
      { x: cosB, y: sinB }
    ]
  })
}
