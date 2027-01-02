import type { Point } from "../geometry/math.js"
import { atan2, cos, length, sin } from "./steady.js"

export interface Element {
  readonly tag: string
  readonly attributes: Readonly<Record<string, string>>
  readonly children: Element[]
}
export type Affine = readonly [number, number, number, number, number, number]
export const SAME: Affine = [1, 0, 0, 1, 0, 0]

const TOKEN = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>/g

export const readSvg = (source: string): Element => {
  const top: Element = { tag: "", attributes: {}, children: [] }
  const open = [top]
  for (const [, closes, tag, said = "", isEmpty] of source.matchAll(TOKEN)) {
    if (closes) {
      open.pop()
      continue
    }
    const pairs = Array.from(said.matchAll(/([\w:.-]+)="([^"]*)"/g), ([, k, v]) => [k!, v!])
    const element = { tag: tag!, attributes: Object.fromEntries(pairs), children: [] }
    open.at(-1)!.children.push(element)
    if (!isEmpty) open.push(element)
  }
  return top.children[0]!
}

export const everyElement = (one: Element): Element[] => [
  one,
  ...one.children.flatMap(everyElement)
]

export const moved = ([a, b, c, d, e, f]: Affine, [x, y]: Point): Point => [
  a * x + c * y + e,
  b * x + d * y + f
]

export const after = (outer: Affine, inner: Affine): Affine => {
  const [a, b, c, d] = outer
  const [e, f] = moved(outer, [inner[4], inner[5]])
  return [
    a * inner[0] + c * inner[1],
    b * inner[0] + d * inner[1],
    a * inner[2] + c * inner[3],
    b * inner[2] + d * inner[3],
    e,
    f
  ]
}

const numbers = (text: string): number[] =>
  (text.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number)

export const readTransform = (source = ""): Affine =>
  Array.from(source.matchAll(/(\w+)\(([^)]*)\)/g)).reduce<Affine>(
    (sum, [, name, values]) => after(sum, stepOf(name!, numbers(values!))),
    SAME
  )

const stepOf = (name: string, [a = 0, b, c = 0, d = 0, e = 0, f = 0]: number[]): Affine => {
  if (name === "matrix") return [a, b ?? 0, c, d, e, f]
  if (name === "translate") return [1, 0, 0, 1, a, b ?? 0]
  if (name === "scale") return [a, 0, 0, b ?? a, 0, 0]
  if (name !== "rotate") throw new Error(`no such transform: ${name}`)
  const [along, across] = [cos((a * Math.PI) / 180), sin((a * Math.PI) / 180)]
  const [x, y] = [b ?? 0, c]
  return [along, across, -across, along, x - along * x + across * y, y - across * x - along * y]
}

export interface Line {
  readonly points: Point[]
  isClosed: boolean
}

export const readPath = (d: string): Line[] => {
  const lines: Line[] = []
  let [at, start]: [Point, Point] = [
    [0, 0],
    [0, 0]
  ]
  for (const [, letter, said] of d.matchAll(/([a-z])([^a-z]*)/gi)) {
    const values = numbers(said!)
    const isOwn = letter === letter!.toLowerCase()
    const kind = letter!.toUpperCase()
    if (kind === "Z") {
      lines.at(-1)!.isClosed = true
      at = start
      continue
    }
    const size = { M: 2, L: 2, H: 1, V: 1, C: 6, Q: 4, A: 7 }[kind]
    if (!size) throw new Error(`no such step: ${letter}`)
    for (let i = 0; i < values.length; i += size) {
      const own = values.slice(i, i + size)
      const from = at
      const near = (x: number, y: number): Point => (isOwn ? [x + from[0], y + from[1]] : [x, y])
      if (kind === "M" && !i) {
        at = start = near(own[0]!, own[1]!)
        lines.push({ points: [at], isClosed: false })
        continue
      }
      if (lines.at(-1)!.isClosed) lines.push({ points: [at], isClosed: false })
      const { points } = lines.at(-1)!
      if (kind === "M" || kind === "L") points.push(near(own[0]!, own[1]!))
      if (kind === "H") points.push([isOwn ? from[0] + own[0]! : own[0]!, from[1]])
      if (kind === "V") points.push([from[0], isOwn ? from[1] + own[0]! : own[0]!])
      if (kind === "C")
        points.push(
          ...curve([from, near(own[0]!, own[1]!), near(own[2]!, own[3]!), near(own[4]!, own[5]!)])
        )
      if (kind === "Q")
        points.push(...curve([from, near(own[0]!, own[1]!), near(own[2]!, own[3]!)]))
      if (kind === "A") points.push(...arc(from, own, near(own[5]!, own[6]!)))
      at = points.at(-1)!
    }
  }
  return lines
}

const far = ([a, b]: Point, [c, d]: Point): number => length(a - c, b - d)

const curve = (handles: ReadonlyArray<Point>): Point[] => {
  const whole = handles.slice(1).reduce((sum, p, i) => sum + far(p, handles[i]!), 0)
  const steps = Math.min(40, Math.max(2, Math.ceil(whole / 1.5)))
  return Array.from({ length: steps }, (_, i) => along(handles, (i + 1) / steps))
}
const along = (handles: ReadonlyArray<Point>, t: number): Point =>
  handles.length === 1
    ? handles[0]!
    : along(
        handles
          .slice(1)
          .map((p, i): Point => [
            handles[i]![0] + (p[0] - handles[i]![0]) * t,
            handles[i]![1] + (p[1] - handles[i]![1]) * t
          ]),
        t
      )

const arc = (from: Point, [rx, ry, , large, sweep]: number[], to: Point): Point[] => {
  const [x, y] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2]
  const grow = Math.max(1, length(x / rx!, y / ry!))
  const [a, b] = [rx! * grow, ry! * grow]
  const under = (x * x) / (a * a) + (y * y) / (b * b)
  const reach = Math.sqrt(Math.max(0, 1 / under - 1)) * (large === sweep ? -1 : 1)
  const [u, v] = [(reach * y) / b, (-reach * x) / a]
  const [cx, cy] = [u * a + (from[0] + to[0]) / 2, v * b + (from[1] + to[1]) / 2]
  const start = atan2((from[1] - cy) / b, (from[0] - cx) / a)
  const raw = atan2((to[1] - cy) / b, (to[0] - cx) / a) - start
  const turn = sweep ? (raw + 4 * Math.PI) % (2 * Math.PI) : -((4 * Math.PI - raw) % (2 * Math.PI))
  const steps = Math.max(2, Math.ceil((Math.abs(turn) * Math.max(a, b)) / 1.5))
  return Array.from({ length: steps }, (_, i): Point => {
    const angle = start + (turn * (i + 1)) / steps
    return [cx + a * cos(angle), cy + b * sin(angle)]
  })
}

export const ellipse = (cx: number, cy: number, rx: number, ry: number): Point[] => {
  const steps = Math.max(12, Math.ceil(Math.max(rx, ry) * 2.5))
  return Array.from({ length: steps }, (_, i): Point => {
    const angle = (i / steps) * 2 * Math.PI
    return [cx + rx * cos(angle), cy + ry * sin(angle)]
  })
}
