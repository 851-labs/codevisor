import type { Layer, Shape } from "./pen.ts"
import { at, dot, minus, unit, length } from "./polygon.ts"
import type { Corner, Point } from "./polygon.ts"

type Axis = "x" | "y"

interface Edge {
  readonly place: number
  readonly starts: boolean
  readonly from: number
  readonly to: number
}

interface Stem {
  readonly low: number
  readonly high: number
  readonly weight: number
}

interface Choice {
  readonly low: number
  readonly high: number
}

interface Move {
  readonly from: number
  readonly to: number
}

export const pixelsAt = (size: number): number => Math.round((16 * size) / 13)

export const fitted = (layers: ReadonlyArray<Layer>, size: number, stroke: number): Layer[] => {
  const k = size / 13
  const middle = pixelsAt(size) / 2
  const scaled = mapLayers(layers, (shape) => ({
    ...shape,
    corners: shape.corners.map((p) =>
      at((p.x - 8) * k + middle, (p.y - 8) * k + middle, scaledRadius(p, k), p.ease)
    )
  }))
  const [x, y] = (["x", "y"] as const).map((axis) => bestMoves(stemsOf(scaled, axis, stroke * k)))
  return mapLayers(scaled, (shape) => ({ ...shape, corners: warped(shape.corners, x!, y!) }))
}

const scaledRadius = (p: Corner, k: number): number | undefined =>
  p.r === undefined ? undefined : p.r * k

const mapLayers = (layers: ReadonlyArray<Layer>, change: (shape: Shape) => Shape): Layer[] =>
  layers.map((layer) => ({ ...layer, shapes: layer.shapes.map(change) }))

const other = (axis: Axis): Axis => (axis === "x" ? "y" : "x")

const STRAIGHT = 0.02

const edgesOf = (corners: ReadonlyArray<Corner>, axis: Axis): Edge[] =>
  corners.flatMap((p, i) => {
    const q = corners[(i + 1) % corners.length]!
    const along = q[other(axis)] - p[other(axis)]
    if (Math.abs(q[axis] - p[axis]) > STRAIGHT || Math.abs(along) < 0.3) return []

    const down = along > 0
    const [from, to] = down ? [p[other(axis)], q[other(axis)]] : [q[other(axis)], p[other(axis)]]
    return [{ place: p[axis], starts: axis === "x" ? !down : down, from, to }]
  })

const WIDEST_STEM = 1.5

const stemsOf = (layers: ReadonlyArray<Layer>, axis: Axis, stroke: number): Stem[] => {
  const edges = layers.flatMap((layer) =>
    layer.shapes.flatMap((shape) => edgesOf(shape.corners, axis))
  )
  const taken = new Set<Edge>()
  const stems = edges
    .filter((e) => e.starts)
    .flatMap((start) => {
      const end = edges
        .filter(
          (e) =>
            !e.starts &&
            !taken.has(e) &&
            isAcross(start, e) &&
            e.place - start.place <= stroke * WIDEST_STEM
        )
        .toSorted((a, b) => a.place - b.place)[0]
      if (!end) return []

      taken.add(start).add(end)
      return [
        {
          low: start.place,
          high: end.place,
          weight: Math.min(start.to - start.from, end.to - end.from)
        }
      ]
    })
  const single = edges
    .filter((e) => !taken.has(e))
    .map((e) => ({ low: e.place, high: e.place, weight: (e.to - e.from) / 2 }))
  return merged([...stems, ...single])
}

const isAcross = (start: Edge, end: Edge): boolean =>
  end.place > start.place + STRAIGHT &&
  end.from < start.to - STRAIGHT &&
  end.to > start.from + STRAIGHT

const merged = (stems: ReadonlyArray<Stem>): Stem[] => {
  const out: Stem[] = []
  for (const stem of stems.toSorted((a, b) => b.high - b.low - (a.high - a.low) || a.low - b.low)) {
    const i = out.findIndex((o) => isPartOf(stem, o))
    if (i < 0) out.push(stem)
    else out[i] = { ...out[i]!, weight: out[i]!.weight + stem.weight }
  }
  return out.toSorted((a, b) => a.low - b.low)
}

const SAME = 0.12

const near = (a: number, b: number): boolean => Math.abs(a - b) < SAME

const isPartOf = (stem: Stem, whole: Stem): boolean => {
  if (stem.low === stem.high) return near(stem.low, whole.low) || near(stem.low, whole.high)
  return near(stem.low, whole.low) && near(stem.high, whole.high)
}

const NEARLY_WHOLE = 0.27

const choicesFor = (stem: Stem): Choice[] => {
  const [low, high] = [Math.floor(stem.low), Math.floor(stem.high)]
  if (stem.low === stem.high) return [low, low + 1].map((place) => ({ low: place, high: place }))

  const whole = Math.max(1, Math.round(stem.high - stem.low))
  const wide = Math.abs(stem.high - stem.low - whole) < NEARLY_WHOLE ? whole : stem.high - stem.low
  return [
    ...[low, low + 1].map((place) => ({ low: place, high: place + wide })),
    ...[high, high + 1].map((place) => ({ low: place - wide, high: place }))
  ]
}

interface Plan {
  readonly cost: number
  readonly choices: ReadonlyArray<Choice>
}

const bestMoves = (stems: ReadonlyArray<Stem>): Move[] => {
  if (stems.length === 0) return []

  const plans = [0, -0.5].map((shift) => {
    const plan = cheapest(stems.map((s) => ({ ...s, low: s.low + shift, high: s.high + shift })))
    return { ...plan, cost: plan.cost + Math.abs(shift) * 0.3 }
  })
  const best = plans[1]!.cost < plans[0]!.cost ? plans[1]! : plans[0]!
  return stems
    .flatMap((stem, i) => [
      { from: stem.low, to: best.choices[i]!.low },
      { from: stem.high, to: best.choices[i]!.high }
    ])
    .toSorted((a, b) => a.from - b.from)
}

const cheapest = (stems: ReadonlyArray<Stem>): Plan => {
  let plans: Plan[] = [{ cost: 0, choices: [] }]
  stems.forEach((stem, i) => {
    plans = choicesFor(stem).map((choice) => {
      const moved = (choice.low + choice.high - stem.low - stem.high) / 2
      const before = plans.map((plan) => ({
        cost: plan.cost + gapCost(stems[i - 1], plan.choices.at(-1), stem, choice),
        choices: [...plan.choices, choice]
      }))
      const best = before.reduce((a, b) => (b.cost < a.cost - 1e-9 ? b : a))
      return {
        cost: best.cost + moved ** 2 * Math.min(4, 1 + stem.weight / 4),
        choices: best.choices
      }
    })
  })
  return plans.reduce((a, b) => (b.cost < a.cost - 1e-9 ? b : a))
}

const gapCost = (
  before: Stem | undefined,
  placed: Choice | undefined,
  stem: Stem,
  choice: Choice
): number => {
  if (!before || !placed) return 0
  const [was, is] = [stem.low - before.high, choice.low - placed.high]
  const closed = was > 0.5 && is < 0.9 ? 6 : 0
  return (is - was) ** 2 * 1.5 + closed
}

const movedBy = (moves: ReadonlyArray<Move>, place: number): number => {
  const [first, last] = [moves[0], moves.at(-1)]
  if (!first || !last) return place
  if (place <= first.from) return place + first.to - first.from
  if (place >= last.from) return place + last.to - last.from

  const i = moves.findIndex((m) => m.from >= place)
  const [a, b] = [moves[i - 1]!, moves[i]!]
  if (b.from - a.from < 1e-6) return b.to
  return a.to + ((b.to - a.to) * (place - a.from)) / (b.from - a.from)
}

const warped = (
  corners: ReadonlyArray<Corner>,
  x: ReadonlyArray<Move>,
  y: ReadonlyArray<Move>
): Corner[] => {
  const places = corners.map((p) => ({ x: movedBy(x, p.x), y: movedBy(y, p.y) }))
  return corners.map((p, i) => {
    if (p.r === undefined) return places[i]!
    const share = Math.min(edgeShare(corners, places, i - 1), edgeShare(corners, places, i))
    return at(places[i]!.x, places[i]!.y, p.r * share, p.ease)
  })
}

const edgeShare = (
  corners: ReadonlyArray<Corner>,
  places: ReadonlyArray<Point>,
  i: number
): number => {
  const [a, b] = [(i + corners.length) % corners.length, (i + 1) % corners.length]
  const [was, is] = [length(minus(corners[b]!, corners[a]!)), length(minus(places[b]!, places[a]!))]
  const bent = reachOf(corners, a) + reachOf(corners, b)
  if (bent > was * 0.97) return is / was
  return Math.min(1, is / bent)
}

const reachOf = (corners: ReadonlyArray<Corner>, i: number): number => {
  const p = corners[i]!
  if (!p.r) return 0
  const back = unit(minus(corners.at(i - 1)!, p))
  const ahead = unit(minus(corners[(i + 1) % corners.length]!, p))
  const half = Math.acos(Math.max(-1, Math.min(1, -dot(back, ahead)))) / 2
  return p.r * Math.tan(half) * (1 + (p.ease ?? 0))
}
