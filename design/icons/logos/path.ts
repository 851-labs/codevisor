import type { Command, Point } from "../source/polygon.ts"
import { arc } from "./arc.ts"

interface Pen {
  readonly now: Point
  readonly start: Point
  readonly handle?: Point
  readonly letter: string
}

const COUNTS: Readonly<Record<string, number>> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  A: 7,
  Z: 0
}
const AFTER_A_MOVE: Readonly<Record<string, string>> = { M: "L", m: "l" }
const ORIGIN = { x: 0, y: 0 }

export const readPath = (source: string): Command[] => {
  const commands: Command[] = []
  let pen: Pen = { now: ORIGIN, start: ORIGIN, letter: "" }
  for (const [letter, values] of stepsOf(source)) {
    const next = draw(pen, letter, values)
    commands.push(...next.commands)
    pen = next.pen
  }
  return commands
}

const stepsOf = (source: string): [string, number[]][] => {
  const steps: [string, number[]][] = []
  for (const [, letter, rest] of source.matchAll(/([a-df-zA-DF-Z])([^a-df-zA-DF-Z]*)/g)) {
    const count = COUNTS[letter!.toUpperCase()]!
    const values = letter!.toUpperCase() === "A" ? arcNumbers(rest!) : numbers(rest!)
    steps.push([letter!, values.slice(0, count)])
    if (!count) continue
    const again = AFTER_A_MOVE[letter!] ?? letter!
    for (let i = count; i + count <= values.length; i += count)
      steps.push([again, values.slice(i, i + count)])
  }
  return steps
}

const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`
const numbers = (text: string): number[] => (text.match(new RegExp(NUMBER, "g")) ?? []).map(Number)
const ARC = new RegExp(
  `(${NUMBER})[\\s,]*(${NUMBER})[\\s,]*(${NUMBER})[\\s,]*([01])[\\s,]*([01])[\\s,]*(${NUMBER})[\\s,]*(${NUMBER})`,
  "g"
)
const arcNumbers = (text: string): number[] =>
  Array.from(text.matchAll(ARC)).flatMap(([, ...values]) => values.map(Number))

const draw = (pen: Pen, letter: string, values: number[]): { commands: Command[]; pen: Pen } => {
  const kind = letter.toUpperCase()
  const from = letter === kind ? ORIGIN : pen.now
  const points = pointsIn(kind, values, pen.now, from)
  const end = kind === "Z" ? pen.start : points.at(-1)!
  const start = kind === "M" ? end : pen.start
  const began: Command[] = pen.letter === "Z" && kind !== "M" ? [at("M", pen.start)] : []
  const { commands, handle } = drawn(kind, pen, points, values)
  const next = { now: end, start, letter: kind, ...(handle && { handle }) }
  return { commands: [...(kind === "Z" ? [] : began), ...commands], pen: next }
}

const pointsIn = (kind: string, values: number[], now: Point, from: Point): Point[] => {
  if (kind === "H") return [{ x: from.x + values[0]!, y: now.y }]
  if (kind === "V") return [{ x: now.x, y: from.y + values[0]! }]
  const pairs = kind === "A" ? values.slice(5) : values
  return Array.from({ length: pairs.length / 2 }, (_, i) => ({
    x: from.x + pairs[i * 2]!,
    y: from.y + pairs[i * 2 + 1]!
  }))
}

const at = (letter: Command["letter"], ...points: Point[]): Command => ({ letter, points })

const drawn = (
  kind: string,
  pen: Pen,
  points: Point[],
  values: number[]
): { commands: Command[]; handle?: Point } => {
  const [p, q, r] = points
  if (kind === "M") return { commands: [at("M", p!)] }
  if (kind === "Z") return { commands: [at("Z")] }
  if (kind === "C") return { commands: [at("C", p!, q!, r!)], handle: q! }
  if (kind === "S") return { commands: [at("C", mirrored(pen, "CS"), p!, q!)], handle: p! }
  if (kind === "Q") return { commands: [quadratic(pen.now, p!, q!)], handle: p! }
  if (kind === "T") {
    const handle = mirrored(pen, "QT")
    return { commands: [quadratic(pen.now, handle, p!)], handle }
  }
  if (kind === "A") return { commands: arc(pen.now, values, p!) }
  return { commands: [at("L", p!)] }
}

const mirrored = ({ now, handle, letter }: Pen, kinds: string): Point =>
  handle && kinds.includes(letter) ? { x: 2 * now.x - handle.x, y: 2 * now.y - handle.y } : now

const quadratic = (from: Point, handle: Point, to: Point): Command => {
  const near = (p: Point): Point => ({
    x: p.x + ((handle.x - p.x) * 2) / 3,
    y: p.y + ((handle.y - p.y) * 2) / 3
  })
  return at("C", near(from), near(to), to)
}
