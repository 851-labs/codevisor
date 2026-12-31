import type { Icon } from "../icon.ts"
import type { Command, Point } from "../polygon.ts"
import { GRID, STROKES, UNITS_PER_POINT_SIZE } from "../render.ts"
import { Bytes } from "./bytes.ts"
import { besideText, mastersOf } from "./master.ts"
import type { Master } from "./master.ts"

const EM = 2048
const FAMILY = "Codevisor Icons"
const UNIT = EM * UNITS_PER_POINT_SIZE
const ADVANCE = Math.round(GRID * UNIT)
const [ASCENT, DESCENT] = [Math.round(0.97 * EM), Math.round(0.27 * EM)]
const FIRST_CODE = 0xe000
const WEIGHT_AXIS = { from: 400, to: 600 }
const STYLES = [
  { name: "Regular", weight: 400 },
  { name: "Medium", weight: 500 },
  { name: "Semibold", weight: 600 }
]

interface GlyphPoint extends Point {
  readonly onCurve: boolean
}

interface Glyph {
  readonly contours: ReadonlyArray<ReadonlyArray<GlyphPoint>>
  readonly steps: ReadonlyArray<Point>
}

export interface Font {
  readonly file: Uint8Array
  readonly codes: Readonly<Record<string, number>>
}

export const font = (icons: ReadonlyArray<Icon>): Font => {
  const masters = mastersOf(icons, [STROKES.regular, STROKES.semibold])
  return {
    file: fontFile([boxGlyph(), ...masters.map(glyphOf)]),
    codes: Object.fromEntries(masters.map(({ name }, i) => [name, FIRST_CODE + i]))
  }
}

const fontFile = (glyphs: ReadonlyArray<Glyph>): Uint8Array => {
  const outlines = glyphs.map(glyphData)
  const tables: Record<string, Bytes> = {
    "OS/2": os2Table(glyphs.length - 1),
    cmap: cmapTable(glyphs.length - 1),
    fvar: fvarTable(),
    glyf: joined(outlines),
    gvar: gvarTable(glyphs),
    head: headTable(),
    hhea: hheaTable(glyphs.length),
    hmtx: hmtxTable(glyphs),
    loca: locaTable(outlines),
    maxp: maxpTable(glyphs),
    name: nameTable(),
    post: new Bytes().u32(0x00030000, 0).u16(-150, 100).u32(0, 0, 0, 0, 0)
  }
  return fileOf(tables)
}

const glyphOf = (master: Master): Glyph => {
  const [regular, semibold] = [0, 1].map((i) =>
    master.layers.flatMap((layer) => contoursOf(layer.weights[i]!))
  )
  const [from, to] = [regular!.flat(), semibold!.flat()]
  return {
    contours: regular!,
    steps: from.map((p, i) => ({ x: to[i]!.x - p.x, y: to[i]!.y - p.y }))
  }
}

const boxGlyph = (): Glyph => {
  const [near, far] = [Math.round(3 * UNIT), Math.round(13 * UNIT)]
  const corners = [
    { x: near, y: 0 },
    { x: near, y: far - near },
    { x: far, y: far - near },
    { x: far, y: 0 }
  ]
  return {
    contours: [corners.map((p) => ({ ...p, onCurve: true }))],
    steps: corners.map(() => ({ x: 0, y: 0 }))
  }
}

const contoursOf = (commands: ReadonlyArray<Command>): GlyphPoint[][] => {
  const contours: GlyphPoint[][] = []
  let pen: Point = { x: 0, y: 0 }
  for (const command of commands) {
    const contour = contours.at(-1)
    if (command.letter === "M") contours.push([placed(command.points[0]!, true)])
    if (command.letter === "L") contour!.push(placed(command.points[0]!, true))
    if (command.letter === "C") contour!.push(...quadratics(pen, command.points))
    if (command.letter === "Z") contour!.pop()
    pen = command.points.at(-1) ?? pen
  }
  return contours
}

const placed = (p: Point, onCurve: boolean): GlyphPoint => {
  const { x, y } = besideText(p, UNIT, EM)
  return { x: Math.round(x), y: Math.round(-y), onCurve }
}

const mid = (p: Point, q: Point): Point => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 })

const bend = (p0: Point, p1: Point, p2: Point, p3: Point): Point => ({
  x: (3 * (p1.x + p2.x) - p0.x - p3.x) / 4,
  y: (3 * (p1.y + p2.y) - p0.y - p3.y) / 4
})

const quadratics = (from: Point, [a, b, to]: ReadonlyArray<Point>): GlyphPoint[] => {
  const [p, q, r] = [mid(from, a!), mid(a!, b!), mid(b!, to!)]
  const [left, right] = [mid(p, q), mid(q, r)]
  const half = mid(left, right)
  return [
    placed(bend(from, p, left, half), false),
    placed(half, true),
    placed(bend(half, right, r, to!), false),
    placed(to!, true)
  ]
}

interface Box {
  readonly left: number
  readonly low: number
  readonly right: number
  readonly high: number
}

const boxOf = (points: ReadonlyArray<Point>): Box => {
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)]
  return {
    left: Math.min(...xs),
    low: Math.min(...ys),
    right: Math.max(...xs),
    high: Math.max(...ys)
  }
}

const glyphData = (glyph: Glyph): Bytes => {
  const points = glyph.contours.flat()
  const box = boxOf(points)
  const out = new Bytes().u16(glyph.contours.length, box.left, box.low, box.right, box.high)
  let last = -1
  for (const contour of glyph.contours) out.u16((last += contour.length))
  out.u16(0)
  points.forEach((p, i) => out.u8((p.onCurve ? 1 : 0) | (i === 0 ? 0x40 : 0)))
  for (const axis of ["x", "y"] as const)
    points.forEach((p, i) => out.u16(p[axis] - (points[i - 1]?.[axis] ?? 0)))
  return out.padTo(4)
}

const joined = (parts: ReadonlyArray<Bytes>): Bytes =>
  parts.reduce((all, part) => all.add(part), new Bytes())

const locaTable = (outlines: ReadonlyArray<Bytes>): Bytes => {
  let place = 0
  return new Bytes().u32(0, ...outlines.map((o) => (place += o.length)))
}

const LONG_OFFSETS = 1

const gvarTable = (glyphs: ReadonlyArray<Glyph>): Bytes => {
  const data = glyphs.map((glyph) => variationOf(glyph.steps))
  const offsetsEnd = 20 + 4 * (glyphs.length + 1)
  const sharedTuple = new Bytes().u16(0x4000)
  let place = 0
  return new Bytes()
    .u16(1, 0, 1, 1)
    .u32(offsetsEnd)
    .u16(glyphs.length, LONG_OFFSETS)
    .u32(offsetsEnd + 2)
    .u32(0, ...data.map((d) => (place += d.length)))
    .add(sharedTuple)
    .add(joined(data))
}

const PRIVATE_POINTS = 0x2000
const MARGINS = [0, 0, 0, 0]

const variationOf = (steps: ReadonlyArray<Point>): Bytes => {
  const all = new Bytes().u8(0)
  for (const axis of ["x", "y"] as const)
    all.add(packed([...steps.map((s) => s[axis]), ...MARGINS]))
  return new Bytes().u16(1, 8, all.length, PRIVATE_POINTS).add(all).padTo(4)
}

const AS_WORDS = 0x40
const LONGEST_RUN = 64

const packed = (values: ReadonlyArray<number>): Bytes => {
  const out = new Bytes()
  for (let i = 0; i < values.length; i += LONGEST_RUN) {
    const run = values.slice(i, i + LONGEST_RUN)
    out.u8(AS_WORDS | (run.length - 1)).u16(...run)
  }
  return out
}

const FIRST_NAME = 256

const fixed = (value: number): number => value * 65536

const fvarTable = (): Bytes => {
  const out = new Bytes().u16(1, 0, 16, 2, 1, 20, STYLES.length, 8)
  out
    .text("wght")
    .u32(fixed(WEIGHT_AXIS.from), fixed(WEIGHT_AXIS.from), fixed(WEIGHT_AXIS.to))
    .u16(0, FIRST_NAME)
  STYLES.forEach((style, i) => out.u16(FIRST_NAME + 1 + i, 0).u32(fixed(style.weight)))
  return out
}

const headTable = (): Bytes =>
  new Bytes()
    .u16(1, 0)
    .u32(0x00010000, 0, 0x5f0f3cf5)
    .u16(0b1011, EM)
    .u32(0, 0, 0, 0)
    .u16(0, -DESCENT, ADVANCE, ASCENT, 0, 8, 2, 1, 0)

const hheaTable = (count: number): Bytes =>
  new Bytes().u16(1, 0, ASCENT, -DESCENT, 0, ADVANCE, 0, 0, ADVANCE, 1, 0, 0, 0, 0, 0, 0, 0, count)

const hmtxTable = (glyphs: ReadonlyArray<Glyph>): Bytes => {
  const out = new Bytes()
  for (const glyph of glyphs) out.u16(ADVANCE, boxOf(glyph.contours.flat()).left)
  return out
}

const maxpTable = (glyphs: ReadonlyArray<Glyph>): Bytes => {
  const points = Math.max(...glyphs.map((g) => g.steps.length))
  const contours = Math.max(...glyphs.map((g) => g.contours.length))
  return new Bytes()
    .u32(0x00010000)
    .u16(glyphs.length, points, contours, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0)
}

const os2Table = (count: number): Bytes =>
  new Bytes()
    .u16(4, ADVANCE, 400, 5, 0, 1331, 1229, 0, 154, 1331, 1229, 0, 717, 102, 530, 0)
    .u8(0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
    .u32(0, 1 << 28, 0, 0)
    .text("CDVS")
    .u16(0x40, FIRST_CODE, FIRST_CODE + count - 1, ASCENT, -DESCENT, 0, ASCENT, DESCENT)
    .u32(1, 0)
    .u16(1040, 1443, 0, FIRST_CODE, 0)

const cmapTable = (count: number): Bytes => {
  const last = FIRST_CODE + count - 1
  return new Bytes()
    .u16(0, 1, 3, 1)
    .u32(12)
    .u16(4, 32, 0, 4, 4, 1, 0, last, 0xffff, 0, FIRST_CODE, 0xffff, 1 - FIRST_CODE, 1, 0, 0)
}

const nameTable = (): Bytes => {
  const names: ReadonlyArray<readonly [number, string]> = [
    [1, FAMILY],
    [2, "Regular"],
    [3, `${FAMILY} 1`],
    [4, FAMILY],
    [5, "Version 1.0"],
    [6, "CodevisorIcons-Regular"],
    [FIRST_NAME, "Weight"],
    ...STYLES.map((style, i) => [FIRST_NAME + 1 + i, style.name] as const)
  ]
  const [out, text] = [new Bytes().u16(0, names.length, 6 + 12 * names.length), new Bytes()]
  for (const [id, value] of names) {
    out.u16(3, 1, 0x409, id, value.length * 2, text.length)
    text.u16(...Array.from(value, (c) => c.charCodeAt(0)))
  }
  return out.add(text)
}

const CHECKSUM_PLACE = 8
const CHECKSUM_TOTAL = 0xb1b0afba

const fileOf = (tables: Readonly<Record<string, Bytes>>): Uint8Array => {
  const tags = Object.keys(tables).toSorted()
  const power = 2 ** Math.floor(Math.log2(tags.length))
  const directory = new Bytes()
    .u32(0x00010000)
    .u16(tags.length, power * 16, Math.log2(power), (tags.length - power) * 16)
  const body = new Bytes()
  const start = 12 + 16 * tags.length
  let head = 0
  for (const tag of tags) {
    const table = tables[tag]!
    if (tag === "head") head = start + body.length
    directory.text(tag).u32(table.sum(), start + body.length, table.length)
    body.add(table).padTo(4)
  }
  const file = directory.add(body)
  const total = new Bytes().u32((CHECKSUM_TOTAL - file.sum() + 2 ** 32) % 2 ** 32).done()
  const bytes = file.done()
  bytes.set(total, head + CHECKSUM_PLACE)
  return bytes
}
