import type { Icon } from "../icon.ts"
import type { Command } from "../polygon.ts"
import { GRID, STROKES, pathText } from "../render.ts"
import { TABLE_UNIT } from "./blood.ts"
import { besideText, mastersOf } from "./master.ts"
import type { Master, MasterLayer } from "./master.ts"

export interface SymbolSet {
  readonly name: string
  readonly svg: string
  readonly contents: string
}

const WEIGHTS = [
  { name: "Ultralight-S", stroke: 0.19, x: 512 },
  { name: "Regular-S", stroke: 1.309, x: 1398 },
  { name: "Black-S", stroke: 2.799, x: 2876 }
]
const POINT_SIZE = 100
const BASELINES = [
  { scale: "S", y: 696 },
  { scale: "M", y: 1126 },
  { scale: "L", y: 1556 }
]
const CAPITALS = 70.459

export const symbolSets = (icons: ReadonlyArray<Icon>): SymbolSet[] =>
  mastersOf(icons, [STROKES.regular, STROKES.semibold]).map((master) => {
    const name = `codevisor.${master.name}`
    return { name, svg: template(name, master), contents: contents(name) }
  })

const contents = (name: string): string =>
  `${JSON.stringify({ info: { author: "xcode", version: 1 }, symbols: [{ filename: `${name}.svg`, idiom: "universal" }] }, null, 2)}\n`

const template = (name: string, master: Master): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<svg xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="0 0 3300 2200">',
    '  <g id="Notes">',
    '    <text id="template-version" x="2840" y="1933">Template v.6.0</text>',
    `    <text id="descriptive-name" x="2840" y="1969">${name}</text>`,
    "  </g>",
    '  <g id="Guides" fill="none" stroke="#27AAE1" stroke-width="0.5">',
    ...BASELINES.flatMap(({ scale, y }) => [
      guide(`Baseline-${scale}`, 263, 3036, y, y),
      guide(`Capline-${scale}`, 263, 3036, y - CAPITALS, y - CAPITALS)
    ]),
    ...WEIGHTS.flatMap(({ name: weight, x }) => [
      guide(`left-margin-${weight}`, x, x, 600, 720),
      guide(`right-margin-${weight}`, x + GRID * TABLE_UNIT, x + GRID * TABLE_UNIT, 600, 720)
    ]),
    "  </g>",
    '  <g id="Symbols">',
    ...WEIGHTS.flatMap(({ name: weight, x, stroke }) => [
      `    <g id="${weight}" transform="matrix(1 0 0 1 ${x} ${BASELINES[0]!.y})">`,
      ...master.layers.map((layer, n) => path(layer, stroke, n)),
      "    </g>"
    ]),
    "  </g>",
    "</svg>",
    ""
  ].join("\n")

const guide = (id: string, x1: number, x2: number, y1: number, y2: number): string =>
  `    <line id="${id}" x1="${x1}" x2="${x2}" y1="${y1}" y2="${y2}"/>`

const extended = ({ weights }: MasterLayer, stroke: number): Command[] => {
  const share = (stroke - STROKES.regular) / (STROKES.semibold - STROKES.regular)
  return weights[0]!.map((c, i) => ({
    ...c,
    points: c.points.map((p, j) => {
      const q = weights[1]![i]!.points[j]!
      return { x: p.x + (q.x - p.x) * share, y: p.y + (q.y - p.y) * share }
    })
  }))
}

const path = (layer: MasterLayer, stroke: number, n: number): string => {
  const commands = extended(layer, stroke).map((c) => ({
    ...c,
    points: c.points.map((p) => besideText(p, TABLE_UNIT, POINT_SIZE))
  }))
  const modes = `monochrome-${n} multicolor-${n}:tintColor hierarchical-${n}:${layer.tone}`
  return `      <path class="${modes}" d="${pathText(commands)}"/>`
}
