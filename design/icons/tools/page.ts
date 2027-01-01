import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"

import type { Weight } from "../source/render.ts"

interface Place {
  readonly x: number
  readonly y: number
}

export interface Box extends Place {
  readonly kind: "box"
  readonly w: number
  readonly h: number
  readonly r?: number
  readonly fill?: string
  readonly line?: string
}

export interface Drawing extends Place {
  readonly kind: "drawing"
  readonly d: string
  readonly k: number
  readonly ink: string
}

export interface Words extends Place {
  readonly kind: "words"
  readonly text: string
  readonly size: number
  readonly weight: Weight
  readonly ink: string
  readonly align: "left" | "center" | "right"
}

export interface AppleSymbol extends Place {
  readonly kind: "symbol"
  readonly name: string
  readonly size: number
  readonly weight: Weight
  readonly ink: string
}

export interface Pixels extends Place {
  readonly kind: "pixels"
  readonly w: number
  readonly h: number
  readonly zoom: number
  readonly items: ReadonlyArray<Item>
}

export interface Blurred extends Place {
  readonly kind: "blurred"
  readonly w: number
  readonly h: number
  readonly by: number
  readonly items: ReadonlyArray<Item>
}

export type Item = Box | Drawing | Words | AppleSymbol | Pixels | Blurred

export interface Page {
  readonly width: number
  readonly height: number
  readonly scale: number
  readonly items: ReadonlyArray<Item>
}

const run = promisify(execFile)
const PAINTER = join(import.meta.dirname, "painter.js")

export const paint = async (page: Page, out: string): Promise<void> => {
  const folder = await mkdtemp(join(tmpdir(), "codevisor-icons-"))
  try {
    await mkdir(dirname(out), { recursive: true })
    await paintIn(folder, page, out)
  } finally {
    await rm(folder, { recursive: true })
  }
}

const paintIn = async (folder: string, page: Page, out: string): Promise<void> => {
  const pixels = await Promise.all(
    of(page, "pixels").map(async ({ items, ...place }, i) => {
      const file = join(folder, `${i}.png`)
      await paintIn(folder, { width: place.w, height: place.h, scale: 1, items }, file)
      return { ...place, file }
    })
  )
  const blurred = await Promise.all(
    of(page, "blurred").map(async ({ items, ...place }, i) => {
      const file = join(folder, `blurred-${i}.png`)
      const inside = { width: place.w, height: place.h, scale: page.scale, items }
      await paintIn(folder, inside, file)
      return { ...place, by: place.by * page.scale, file }
    })
  )
  const description = join(folder, `${basename(out)}.json`)
  await writeFile(
    description,
    JSON.stringify({
      width: page.width,
      height: page.height,
      scale: page.scale,
      svg: svgOf(page),
      pixels,
      blurred,
      symbols: of(page, "symbol"),
      texts: of(page, "words")
    })
  )
  await run("osascript", ["-l", "JavaScript", PAINTER, description, out])
}

const of = <Kind extends Item["kind"]>(
  page: Page,
  kind: Kind
): Array<Extract<Item, { readonly kind: Kind }>> =>
  page.items.filter((item): item is Extract<Item, { readonly kind: Kind }> => item.kind === kind)

const svgOf = ({ width, height, items }: Page): string => {
  const shapes = items.flatMap((item) => {
    if (item.kind === "box") return [boxText(item)]
    if (item.kind === "drawing") return [drawingText(item)]
    return []
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${shapes.join("")}</svg>`
}

const boxText = ({ x, y, w, h, r = 0, fill, line }: Box): string => {
  const inside = fill ? `#${fill}` : "none"
  const edge = line ? ` stroke="#${line}"` : ""
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${inside}"${edge}/>`
}

const drawingText = ({ d, x, y, k, ink }: Drawing): string =>
  `<path transform="translate(${x} ${y}) scale(${k})" fill="#${ink}" d="${d}"/>`
