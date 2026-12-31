import type { Icon } from "../icon.ts"
import { GRID, STROKES, UNITS_PER_POINT_SIZE } from "../render.ts"
import { beginningsOf, besideText, lettersOf, mastersOf, numberText, pointsOf } from "./master.ts"
import type { Master } from "./master.ts"

const POINT_SIZE = 100
export const MEDIUM_SCALE = 1.276
export const TABLE_UNIT = (POINT_SIZE * UNITS_PER_POINT_SIZE) / MEDIUM_SCALE
const WEIGHTS = { regular: -0.1816, semibold: 0.1684 }
const QUIET = 45

export const bloodTable = (icons: ReadonlyArray<Icon>): string => {
  const strokes = [STROKES.regular, STROKES.semibold]
  const masters = [...mastersOf(icons, strokes), ...beginningsOf(icons, strokes)]
  return [
    "// Codevisor's icons, by names that macOS doesn't know. Made by design/icons. Don't edit it.",
    '#include "../ui/mac/ui_outlines.h"',
    "",
    ...masters.flatMap(numbers),
    "",
    "static const UiOutline codevisor[] = {",
    ...masters.flatMap(entries),
    "};",
    "",
    "UI_OUTLINES(codevisor);",
    ""
  ].join("\n")
}

const idOf = (master: Master): string => master.name.replaceAll(/[-.]/g, "_")

const list = (points: ReadonlyArray<{ x: number; y: number }>): string =>
  points.flatMap((p) => [numberText(p.x, 2), numberText(p.y, 2)]).join(",")

const numbers = (master: Master): string[] => {
  const [regular, semibold] = [0, 1].map((i) =>
    master.layers
      .flatMap((layer) => pointsOf(layer.weights[i]!))
      .map((p) => besideText(p, TABLE_UNIT, POINT_SIZE))
  )
  const steps = regular!.map((p, i) => ({
    x: (semibold![i]!.x - p.x) / (WEIGHTS.semibold - WEIGHTS.regular),
    y: (semibold![i]!.y - p.y) / (WEIGHTS.semibold - WEIGHTS.regular)
  }))
  const middle = regular!.map((p, i) => ({
    x: p.x - steps[i]!.x * WEIGHTS.regular,
    y: p.y - steps[i]!.y * WEIGHTS.regular
  }))
  return [
    `static const float ${idOf(master)}_at[] = { ${list(middle)} };`,
    `static const float ${idOf(master)}_step[] = { ${list(steps)} };`
  ]
}

const entries = (master: Master): string[] => {
  const side = numberText(GRID * TABLE_UNIT, 2)
  const top = numberText(besideText({ x: 0, y: 0 }, TABLE_UNIT, POINT_SIZE).y, 2)
  const letters = master.layers.map((layer) => lettersOf(layer.weights[0]!)).join("|")
  const entry = (name: string, quiet: number): string => {
    const covers = master.layers
      .map((layer) => (layer.tone === "secondary" ? quiet : 100))
      .join(",")
    return `    { "codevisor.${name}", { 0, ${top}, ${side}, ${side} }, 0, false, "${letters}",
      ${idOf(master)}_at, ${idOf(master)}_step, (const uint8_t[]){ ${covers} }, NULL, NULL, NULL },`
  }
  if (master.layers.every((layer) => layer.tone === "primary")) return [entry(master.name, 100)]
  return [entry(master.name, 100), entry(`${master.name}.quiet`, QUIET)]
}
