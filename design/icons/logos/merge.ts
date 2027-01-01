import type { Command } from "../source/polygon.ts"
import { signedArea } from "../source/polygon.ts"
import { polylines } from "./flat.ts"
import type { PaintedLayer } from "./picture.ts"

export const merged = (layers: ReadonlyArray<PaintedLayer>): PaintedLayer[] => {
  const done: { layer: PaintedLayer; isPlain: boolean }[] = []
  for (const layer of layers.map(turnedOneWay)) {
    const before = done.at(-1)
    const isPlain = isSingle(layer)
    if (before?.isPlain && isPlain && isMore(before.layer, layer))
      before.layer = { ...before.layer, commands: [...before.layer.commands, ...layer.commands] }
    else done.push({ layer, isPlain })
  }
  return done.map(({ layer }) => layer)
}

const isSingle = ({ commands }: PaintedLayer): boolean =>
  commands.filter(({ letter }) => letter === "M").length === 1

const isMore = (before: PaintedLayer, layer: PaintedLayer): boolean =>
  typeof layer.paint === "number" &&
  before.paint === layer.paint &&
  [before, layer].every((one) => one.alpha > 0.995 && !one.isEvenOdd && !one.mesh)

const turnedOneWay = (layer: PaintedLayer): PaintedLayer => {
  if (!isSingle(layer) || layer.isEvenOdd) return layer
  const [line] = polylines(layer.commands)
  return signedArea(line!.points) < 0 ? { ...layer, commands: reversed(layer.commands) } : layer
}

const reversed = (commands: ReadonlyArray<Command>): Command[] => {
  const steps = commands.filter(({ letter }) => letter !== "Z")
  const ends = steps.map(({ points }) => points.at(-1)!)
  return [
    { letter: "M", points: [ends.at(-1)!] },
    ...steps.slice(1).map((_, i): Command => {
      const at = steps.length - 1 - i
      const { letter, points } = steps[at]!
      return { letter, points: [...points.slice(0, -1).toReversed(), ends[at - 1]!] }
    }),
    { letter: "Z", points: [] }
  ]
}
