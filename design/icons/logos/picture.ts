import type { Command, Point } from "../source/polygon.ts"
import { SAME, after, movedPath, readTransform } from "./affine.ts"
import type { Affine } from "./affine.ts"
import { clipped } from "./clip.ts"
import { channels, fraction, readColor } from "./color.ts"
import { along } from "./flat.ts"
import { linkOf, readGradient } from "./gradient.ts"
import type { Box, Gradient } from "./gradient.ts"
import { merged } from "./merge.ts"
import { meshOf } from "./mesh.ts"
import { shapeOf } from "./shapes.ts"
import { slimmed } from "./slim.ts"
import { stroked } from "./strokes.ts"
import { PLAIN, readSheet, styleOf } from "./style.ts"
import type { Sheet, Style } from "./style.ts"
import { everyElement, readXml } from "./xml.ts"
import type { Element } from "./xml.ts"

export interface PaintedLayer {
  readonly commands: ReadonlyArray<Command>
  readonly isEvenOdd: boolean
  readonly alpha: number
  readonly paint: number | Gradient
  readonly blur?: number
  readonly mesh?: ReadonlyArray<number>
}
interface Drawing {
  readonly isClip?: boolean
  readonly named: ReadonlyMap<string, Element>
  readonly sheet: Sheet
}
interface Around {
  readonly style: Style
  readonly place: Affine
  readonly alpha: number
}

const SIDE = 32
const MANY = 100
const WHOLE = shapeOf({
  tag: "rect",
  attributes: { width: `${SIDE}`, height: `${SIDE}` },
  children: [],
  text: ""
})
const HIDDEN = new Set(
  "defs clipPath mask symbol linearGradient radialGradient filter title style script metadata".split(
    " "
  )
)

export const readPicture = (source: string): PaintedLayer[] => {
  const svg = readXml(source)
  const elements = everyElement(svg)
  const named = new Map(
    elements.flatMap((one) => (one.attributes["id"] ? [[one.attributes["id"], one]] : []))
  )
  const styles = elements.filter(({ tag }) => tag === "style").map(({ text }) => text)
  const drawing = { named, sheet: readSheet(styles.join("\n")) }
  const layers = layersOf(svg, drawing, { style: PLAIN, place: inSquare(svg), alpha: 1 })
    .filter((layer) => !layer.blur)
    .map((layer) => ({ ...layer, commands: slimmed(clipped(layer.commands, WHOLE)!) }))
    .filter((layer) => layer.commands.length > 0)
  return layers.length > MANY ? merged(layers) : layers
}

const inSquare = ({ attributes }: Element): Affine => {
  const sizes = [attributes["width"], attributes["height"]].map((v) => Number.parseFloat(v ?? "32"))
  const said = attributes["viewBox"]?.trim().split(/[\s,]+/)
  const [x = 0, y = 0, width = SIDE, height = SIDE] = said?.map(Number) ?? [0, 0, ...sizes]
  const scale = SIDE / Math.max(width, height)
  return [
    scale,
    0,
    0,
    scale,
    (SIDE - width * scale) / 2 - x * scale,
    (SIDE - height * scale) / 2 - y * scale
  ]
}

const layersOf = (element: Element, drawing: Drawing, around: Around): PaintedLayer[] => {
  if (HIDDEN.has(element.tag)) return []
  const style = styleOf(element, around.style, drawing.sheet)
  if (style["display"] === "none" || style["visibility"] === "hidden") return []
  const place = after(around.place, readTransform(element.attributes["transform"]))
  const alpha = around.alpha * fraction(style["opacity"] ?? "1")
  const here = { style, place, alpha }
  const used = element.tag === "use" && drawing.named.get(linkOf(element)!)
  if (used) {
    const [x, y] = ["x", "y"].map((name) => Number(element.attributes[name] ?? 0))
    const shown = used.tag === "symbol" ? { ...used, tag: "g" } : used
    return layersOf(shown, drawing, { ...here, place: after(place, [1, 0, 0, 1, x!, y!]) })
  }
  const layers = [
    ...paintedOf(element, drawing, here),
    ...element.children.flatMap((child) => layersOf(child, drawing, here))
  ]
  return ["clip-path", "mask"].reduce(
    (left, name) => within(left, urlOf(style[name]), drawing, here),
    softened(layers, urlOf(style["filter"]), drawing, here)
  )
}

const urlOf = (said = ""): string | undefined => said.match(/url\(["']?#([^"')]+)/)?.[1]

const softened = (
  layers: PaintedLayer[],
  link: string | undefined,
  { named }: Drawing,
  { place }: Around
): PaintedLayer[] => {
  const steps = link === undefined ? [] : (named.get(link)?.children ?? [])
  const blur = steps.find(({ tag }) => tag === "feGaussianBlur")
  if (!blur) return layers
  if (steps.some(({ tag }) => tag === "feComposite")) return []
  if (steps.some(({ tag }) => tag === "feOffset")) return layers
  const size =
    Number(blur.attributes["stdDeviation"]) *
    Math.sqrt(Math.abs(place[0] * place[3] - place[1] * place[2]))
  return layers.map((layer) => ({ ...layer, blur: size }))
}

const within = (
  layers: PaintedLayer[],
  link: string | undefined,
  drawing: Drawing,
  here: Around
): PaintedLayer[] => {
  const element = link === undefined ? undefined : drawing.named.get(link)
  if (!element || !layers.length) return layers
  const shown = { ...element, tag: "g", attributes: {} }
  const isClip = element.tag === "clipPath"
  const bounds = layersOf(shown, { ...drawing, isClip }, { ...here, style: PLAIN, alpha: 1 })
  const shape = bounds.flatMap(({ commands }) => commands)
  if (layers.every((layer) => layer.blur)) return []
  if (layers.some((layer) => layer.blur))
    return [{ commands: shape, isEvenOdd: false, alpha: 1, paint: 0, mesh: meshOf(layers) }]
  const light = element.tag === "mask" ? lightOf(bounds[0]!) : 1
  return layers.flatMap((layer) => {
    const commands = clipped(layer.commands, shape) ?? layer.commands
    return commands.length ? [{ ...layer, commands, alpha: layer.alpha * light }] : []
  })
}

const lightOf = ({ paint, alpha }: PaintedLayer): number => {
  if (typeof paint !== "number") return 1
  const [r, g, b] = channels(paint)
  return (alpha * (0.2125 * r + 0.7154 * g + 0.0721 * b)) / 255
}

const paintedOf = (element: Element, drawing: Drawing, here: Around): PaintedLayer[] => {
  const shape = shapeOf(element)
  if (!shape.length) return []
  const { style, place } = here
  if (drawing.isClip)
    return [{ commands: movedPath(place, shape), isEvenOdd: false, alpha: 1, paint: 0 }]
  const box = boxOf(shape)
  const fill = paintOf(style["fill"]!, drawing, here, box)
  const stroke = paintOf(style["stroke"]!, drawing, here, box)
  const line = {
    width: Number.parseFloat(style["stroke-width"]!),
    cap: style["stroke-linecap"]!,
    join: style["stroke-linejoin"]!,
    limit: Number(style["stroke-miterlimit"])
  }
  const filled = fill && {
    commands: movedPath(place, shape),
    isEvenOdd: style["fill-rule"] === "evenodd",
    alpha: fill.alpha * here.alpha * fraction(style["fill-opacity"]!),
    paint: fill.paint
  }
  const edged = stroke &&
    line.width > 0 && {
      commands: movedPath(place, stroked(shape, line)),
      isEvenOdd: false,
      alpha: stroke.alpha * here.alpha * fraction(style["stroke-opacity"]!),
      paint: stroke.paint
    }
  const isUnder = style["paint-order"]?.startsWith("stroke")
  return (isUnder ? [edged, filled] : [filled, edged])
    .filter((one) => !!one)
    .filter((one) => one.alpha > 0.005)
}

const paintOf = (
  said: string,
  { named }: Drawing,
  { style, place }: Around,
  box: Box
): { paint: number | Gradient; alpha: number } | undefined => {
  const link = urlOf(said)
  const element = link === undefined ? undefined : named.get(link)
  if (element) return { paint: readGradient(element, named, box, place), alpha: 1 }
  if (link !== undefined) return undefined
  const color = readColor(said === "currentColor" ? style["color"]! : said)
  return color && { paint: color.ink, alpha: color.alpha }
}

export const boxOf = (commands: ReadonlyArray<Command>): Box => {
  const points: Point[] = []
  let last = { x: 0, y: 0 }
  for (const { letter, points: here } of commands) {
    if (letter === "C")
      points.push(...Array.from({ length: 7 }, (_, i) => along(last, here, (i + 1) / 8)))
    if (here.length) points.push((last = here.at(-1)!))
  }
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)]
  const [x, y] = [Math.min(...xs), Math.min(...ys)]
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

export const SQUARE = SIDE
export const UNMOVED = SAME
