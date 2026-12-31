import { dashedPath } from "./dashes.mjs"
import { definitionsIn, openingOf, textOf, treeOf, without } from "./markup.mjs"
import { ringsOf } from "./round-gradients.mjs"

const DEFINITIONS = new Set([
  "defs",
  "clipPath",
  "mask",
  "filter",
  "linearGradient",
  "radialGradient"
])
const EFFECTS = ["clip-path", "mask", "filter", "opacity"]
const UNSEEN = ["class", "data-r", "id"]
const REFERENCE = /^url\(#([^)]*)\)$/
const TRANSFORM = /(\w+)\(([^)]*)\)/g

export const sceneOf = (svg) => {
  const root = treeOf(svg)
  const { width, height, viewBox } = root.attributes
  const definitions = definitionsIn(root)
  const gradients = [...definitions.values()].filter(({ tag }) => tag === "linearGradient")
  const xmlns = "http://www.w3.org/2000/svg"
  const head = openingOf({ xmlns, width, height, viewBox }).replace("<g", "<svg")
  const room = {
    definitions,
    open: "",
    close: "",
    scale: Number(width) / Number(viewBox.split(" ")[2])
  }
  return {
    head: `${head}<defs>${gradients.map(textOf).join("")}</defs>`,
    parts: partsOf(root.children, room)
  }
}

const partsOf = (nodes, room) => {
  const parts = []
  for (const node of nodes) {
    for (const part of partsFor(node, room)) add(parts, part)
  }
  return parts
}

const add = (parts, part) => {
  const last = parts.at(-1)
  if (part.markup === undefined || last?.markup === undefined) parts.push(part)
  else last.markup += part.markup
}

const partsFor = (node, room) => {
  if (DEFINITIONS.has(node.tag)) return []
  const { transform } = node.attributes
  const inside = transform === undefined ? room : entered(room, { transform })
  const kept = without(node.attributes, [...EFFECTS, ...UNSEEN, "transform"])
  if (node.tag === "g") {
    const inherited = Object.keys(kept).length === 0 ? inside : entered(inside, kept)
    return withEffects(partsOf(node.children, inherited), node.attributes, inside)
  }
  return withEffects(shapeParts({ ...node, attributes: kept }, inside), node.attributes, inside)
}

const shapeParts = (shape, room) => {
  if (shape.attributes["paint-order"] === "stroke") {
    const plain = without(shape.attributes, ["paint-order"])
    return [
      ...shapeParts({ ...shape, attributes: { ...plain, fill: "none" } }, room),
      ...shapeParts({ ...shape, attributes: without(plain, ["stroke"]) }, room)
    ]
  }
  const gradient = room.definitions.get(shape.attributes.fill?.match(REFERENCE)?.[1])
  if (gradient?.tag === "radialGradient") return roundGradientParts(shape, gradient, room)
  if (shape.attributes["stroke-dasharray"] !== undefined) return [marked(dashed(shape), room)]
  return [marked(shape, room)]
}

const roundGradientParts = (shape, gradient, room) => {
  const { attributes } = shape
  const outline = { ...shape, attributes: without(attributes, ["fill", "stroke", "fill-opacity"]) }
  const filled = {
    parts: partsOf(ringsOf(gradient, attributes), room),
    clip: marked(outline, room).markup,
    opacity: Number(attributes["fill-opacity"] ?? 1)
  }
  if (attributes.stroke === undefined) return [filled]
  return [filled, marked({ ...shape, attributes: { ...attributes, fill: "none" } }, room)]
}

const dashed = (shape) => ({
  tag: "path",
  attributes: {
    ...without(shape.attributes, ["stroke-dasharray", "d", "cx", "cy", "rx", "ry", "r"]),
    d: dashedPath(shape)
  },
  children: []
})

const withEffects = (parts, attributes, room) => {
  const opacity = Number(attributes.opacity ?? 1)
  const clip = definitionOf(attributes["clip-path"], room)
  const mask = definitionOf(attributes.mask, room)
  const filter = definitionOf(attributes.filter, room)
  if (opacity === 1 && !clip && !mask && !filter) return parts

  const layer = { parts, opacity }
  if (clip) layer.clip = clip.children.map((child) => marked(child, room).markup).join("")
  if (mask) layer.mask = [maskedRegion(mask, room)]
  if (filter) layer.blur = Number(filter.children[0].attributes.stdDeviation) * room.scale
  return [layer]
}

const maskedRegion = ({ attributes, children }, room) => {
  const { x, y, width, height } = attributes
  const region = { tag: "rect", attributes: { x, y, width, height }, children: [] }
  return { parts: partsOf(children, room), clip: marked(region, room).markup, opacity: 1 }
}

const definitionOf = (reference, room) =>
  room.definitions.get(reference?.match(REFERENCE)?.[1] ?? "")

const marked = (shape, room) => ({ markup: `${room.open}${textOf(shape)}${room.close}` })

const entered = (room, attributes) => ({
  ...room,
  open: room.open + openingOf(attributes),
  close: `</g>${room.close}`,
  scale: room.scale * scaleOf(attributes.transform ?? "")
})

const scaleOf = (transform) => {
  let scale = 1
  for (const [, name, text] of transform.matchAll(TRANSFORM)) {
    const numbers = text.split(/[\s,]+/).map(Number)
    if (name === "scale") scale *= Math.sqrt(Math.abs(numbers[0] * (numbers[1] ?? numbers[0])))
    if (name === "matrix") {
      scale *= Math.sqrt(Math.abs(numbers[0] * numbers[3] - numbers[1] * numbers[2]))
    }
  }
  return scale
}
