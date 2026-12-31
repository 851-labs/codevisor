import { curved, endOf, straight, straightCurve } from "./contour.ts"
import type { Contour, Segment } from "./contour.ts"
import { length, minus } from "./polygon.ts"

export type Rows = ReadonlyArray<ReadonlyArray<Segment>>

const GAP = 1
const OTHER_LETTER = 0.5
const NEARBY = 1.5

export const alignedContours = (contours: ReadonlyArray<Contour>, together: number): Contour[] => {
  const [first, ...others] = groupsOf(contours, together).map(rowsOf)
  const rows = others.reduce((all, next) => joined(all, next), first!)
  return contours.map((_, i) => rows.map((row) => inLetterOf(row, row[i]!)))
}

const groupsOf = (contours: ReadonlyArray<Contour>, size: number): Contour[][] =>
  Array.from({ length: contours.length / size }, (_, i) => contours.slice(i * size, (i + 1) * size))

const rowsOf = (group: ReadonlyArray<Contour>): Rows =>
  group[0]!.map((_, i) => group.map((contour) => contour[i]!))

const inLetterOf = (row: ReadonlyArray<Segment>, segment: Segment): Segment =>
  row.some(({ letter }) => letter === "C") ? curved(segment) : segment

const joined = (all: Rows, next: Rows): Rows => {
  const start = all[0]?.at(-1)?.from
  const [best] = next
    .map((_, i) => [...next.slice(i), ...next.slice(0, i)])
    .filter(([row], i) => i === 0 || length(minus(row!.at(-1)!.from, start!)) < NEARBY)
    .map((turned) => ({ turned, steps: cheapest(all, turned) }))
    .toSorted((a, b) => a.steps.cost - b.steps.cost)
  if (!best) return all.map((row) => [...row, ...row])
  return walked(all, best.turned, best.steps)
}

type Step = "both" | "first" | "second"

interface Steps {
  readonly cost: number
  readonly last?: { readonly step: Step; readonly before: Steps }
}

const cheapest = (all: Rows, next: Rows): Steps => {
  let above: Steps[] = []
  for (let i = 0; i <= all.length; i++) {
    const line: Steps[] = []
    for (let j = 0; j <= next.length; j++) {
      const ways = [
        ...(i > 0 && j > 0
          ? [stepped(above[j - 1]!, "both", apart(all[i - 1]!, next[j - 1]!))]
          : []),
        ...(i > 0 ? [stepped(above[j]!, "first", GAP + sizeOf(all[i - 1]!))] : []),
        ...(j > 0 ? [stepped(line[j - 1]!, "second", GAP + sizeOf(next[j - 1]!))] : [])
      ]
      line.push(ways.length > 0 ? ways.reduce((a, b) => (b.cost < a.cost ? b : a)) : { cost: 0 })
    }
    above = line
  }
  return above.at(-1)!
}

const stepped = (before: Steps, step: Step, cost: number): Steps => ({
  cost: before.cost + cost,
  last: { step, before }
})

const apart = (a: ReadonlyArray<Segment>, b: ReadonlyArray<Segment>): number => {
  const latest = a.slice(-b.length)
  return b.reduce((sum, segment, i) => {
    const other = latest[i]!
    const letters = other.letter === segment.letter ? 0 : OTHER_LETTER
    const ends = length(minus(endOf(other), endOf(segment)))
    return sum + (letters + length(minus(other.from, segment.from)) + ends) / b.length
  }, 0)
}

const sizeOf = (row: ReadonlyArray<Segment>): number =>
  row.reduce((sum, s) => sum + length(minus(endOf(s), s.from)), 0) / row.length

const walked = (all: Rows, next: Rows, steps: Steps): Rows => {
  const order: Step[] = []
  for (let at = steps.last; at; at = at.before.last) order.unshift(at.step)
  let [i, j] = [0, 0]
  return order.map((step) => {
    const first = step === "second" ? waitingAt(all, i, next[j]!) : all[i++]!
    const second = step === "first" ? waitingAt(next, j, first) : next[j++]!
    return [...first, ...second]
  })
}

const waitingAt = (rows: Rows, i: number, like: ReadonlyArray<Segment>): Segment[] =>
  rows[i % rows.length]!.map(({ from }, k) =>
    like[k % like.length]!.letter === "L" ? straight(from, from) : straightCurve(from, from)
  )
