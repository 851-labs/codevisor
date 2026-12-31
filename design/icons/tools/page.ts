import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { pixelsAt } from "../source/fit.ts"
import type { Icon } from "../source/icon.ts"
import type { Command, Point } from "../source/polygon.ts"
import { UNITS_PER_POINT_SIZE, drawn, drawnForPixels, pathText } from "../source/render.ts"
import type { DrawnLayer, Variant, Weight } from "../source/render.ts"

export interface Drawing {
  readonly kind: "path" | "rect" | "symbol" | "text"
  readonly [field: string]: unknown
}

export interface Pixels {
  readonly kind: "pixels"
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly zoom?: number
  readonly items: ReadonlyArray<Item>
}

export type Item = Drawing | Pixels

const run = promisify(execFile)

export interface Page {
  readonly width: number
  readonly height: number
  readonly scale: number
  readonly items: ReadonlyArray<Item>
}

export interface Look {
  readonly size: number
  readonly ink: string
  readonly weight?: Weight
  readonly variant?: Variant
  readonly quiet?: string
  readonly move?: (layer: string, p: Point) => Point
}

export const turn =
  (degrees: number, around: Point = { x: 8, y: 8 }) =>
  (p: Point): Point => {
    const [sin, cos] = [Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180)]
    const [x, y] = [p.x - around.x, p.y - around.y]
    return { x: around.x + x * cos - y * sin, y: around.y + x * sin + y * cos }
  }

export const iconAt = (icon: Icon, x: number, y: number, look: Look): Item[] => {
  const k = look.size * UNITS_PER_POINT_SIZE
  return drawn(icon, look.variant ?? "outlined", look.weight ?? "regular").map((layer) => ({
    kind: "path",
    d: pathText(movedLayer(layer, look.move)),
    x: x - 8 * k,
    y: y - 8 * k,
    k,
    fill: layer.tone === "secondary" ? (look.quiet ?? look.ink) : look.ink
  }))
}

const movedLayer = (layer: DrawnLayer, move: Look["move"]): ReadonlyArray<Command> => {
  if (!move) return layer.commands
  return layer.commands.map((c) => ({ ...c, points: c.points.map((p) => move(layer.name, p)) }))
}

export const pixelIconAt = (icon: Icon, x: number, y: number, look: Look): Item[] => {
  const half = pixelsAt(look.size) / 2
  return drawnForPixels(icon, look.variant ?? "outlined", look.weight ?? "regular", look.size).map(
    (layer) => ({
      kind: "path",
      d: pathText(layer.commands),
      x: Math.round(x - half),
      y: Math.round(y - half),
      fill: layer.tone === "secondary" ? (look.quiet ?? look.ink) : look.ink
    })
  )
}

export const symbolAt = (name: string, x: number, y: number, look: Look): Item => ({
  kind: "symbol",
  name,
  x,
  y,
  size: look.size,
  weight: look.weight,
  fill: look.ink
})

export const paintPage = async (painter: string, page: Page, out: string): Promise<void> => {
  const pictures = await mkdtemp(join(tmpdir(), "codevisor-icons-"))
  try {
    const items = await Promise.all(
      page.items.map((item, i) => withPicture(painter, item, join(pictures, `${i}.png`)))
    )
    await paintAlone(painter, { ...page, items }, out)
  } finally {
    await rm(pictures, { recursive: true })
  }
}

type Painted = Omit<Page, "items"> & { readonly items: ReadonlyArray<object> }

const withPicture = async (painter: string, item: Item, name: string): Promise<object> => {
  if (item.kind !== "pixels") return item

  const { items, ...place } = item
  await paintAlone(painter, { width: item.w, height: item.h, scale: 1, items }, name)
  return { ...place, name }
}

const paintAlone = async (painter: string, page: Painted, out: string): Promise<void> => {
  const file = `${out}.json`
  await writeFile(file, JSON.stringify(page))
  const { stdout } = await run(painter, [file, out])
  if (stdout) console.log(stdout.trim())
  await rm(file)
}
