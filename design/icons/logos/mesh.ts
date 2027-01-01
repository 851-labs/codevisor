import type { Command } from "../source/polygon.ts"
import { ringsOf } from "./clip.ts"
import { channels, inkOf } from "./color.ts"
import { colorAt } from "./gradient.ts"
import type { PaintedLayer } from "./picture.ts"

export const MESH_SIDE = 16
const [LOW, CELLS, CELL] = [-16, 128, 0.5]

export const meshOf = (layers: ReadonlyArray<PaintedLayer>): number[] => {
  const field = Array.from({ length: CELLS * CELLS }, () => [1, 1, 1])
  for (const layer of layers) {
    const cover = blurred(coverOf(layer.commands), (layer.blur ?? 0) / CELL)
    const ink = typeof layer.paint === "number" ? layer.paint : colorAt(layer.paint, 0.5).ink
    const color = channels(ink).map((v) => v / 255)
    for (const [i, share] of cover.entries())
      field[i] = field[i]!.map((v, n) => v + (color[n]! - v) * share * layer.alpha)
  }
  return Array.from({ length: MESH_SIDE ** 2 }, (_, i) => {
    const place = (step: number): number => {
      const at = ((step - 0.5) / (MESH_SIDE - 2)) * 32
      return Math.min(CELLS - 1, Math.max(0, Math.round((at - LOW) / CELL - 0.5)))
    }
    const color = field[place(Math.floor(i / MESH_SIDE)) * CELLS + place(i % MESH_SIDE)]!
    return inkOf(color.map((v) => v * 255))
  })
}

const coverOf = (commands: ReadonlyArray<Command>): Float64Array => {
  const cover = new Float64Array(CELLS * CELLS)
  const rings = ringsOf(commands)
  for (let row = 0; row < CELLS; row++) {
    const y = LOW + (row + 0.5) * CELL
    const crossings = rings
      .flatMap((ring) =>
        ring.flatMap((p, i) => {
          const q = ring[(i + 1) % ring.length]!
          return p.y <= y === q.y <= y ? [] : [p.x + ((y - p.y) / (q.y - p.y)) * (q.x - p.x)]
        })
      )
      .toSorted((a, b) => a - b)
    for (let column = 0; column < CELLS; column++) {
      const x = LOW + (column + 0.5) * CELL
      cover[row * CELLS + column] = crossings.filter((at) => at < x).length % 2
    }
  }
  return cover
}

const blurred = (cover: Float64Array, sigma: number): Float64Array => {
  if (!sigma) return cover
  const reach = Math.ceil(sigma * 3)
  const weights = Array.from({ length: reach * 2 + 1 }, (_, i) =>
    Math.exp(-((i - reach) ** 2) / (2 * sigma ** 2))
  )
  const all = weights.reduce((a, b) => a + b)
  const smear = (from: Float64Array, step: number): Float64Array =>
    from.map((_, i) => {
      const here = Math.floor(i / step) % CELLS
      const line = i - here * step
      return weights.reduce((sum, weight, n) => {
        const at = Math.min(CELLS - 1, Math.max(0, here + n - reach))
        return sum + (weight / all) * from[line + at * step]!
      }, 0)
    })
  return smear(smear(cover, 1), CELLS)
}

const TO_P3 = [
  [0.8225, 0.1774, 0],
  [0.0332, 0.9669, 0],
  [0.0171, 0.0724, 0.9108]
]
export const inP3 = (ink: number): number => {
  const color = channels(ink).map((v) => v / 255)
  const light = color.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  const wide = TO_P3.map((row) => row.reduce((sum, share, i) => sum + share * light[i]!, 0))
  return inkOf(wide.map((v) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)))
}
