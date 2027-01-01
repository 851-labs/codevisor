import type { Icon } from "../icon.ts"
import { GRID, STROKES, UNITS_PER_POINT_SIZE } from "../render.ts"
import { besideText, lettersOf, mastersOf, numberText, pointsOf, shadedOf } from "./master.ts"
import type { Master } from "./master.ts"

const POINT_SIZE = 100
export const MEDIUM_SCALE = 1.276
export const TABLE_UNIT = (POINT_SIZE * UNITS_PER_POINT_SIZE) / MEDIUM_SCALE
const WEIGHTS = { regular: -0.1816, semibold: 0.1684 }

export const bloodTable = (icons: ReadonlyArray<Icon>): string => {
  const strokes = [STROKES.regular, STROKES.semibold]
  const masters = [...mastersOf(icons, strokes), ...shadedOf(icons, strokes)]
  return [
    "// Codevisor's icons, by names that macOS doesn't know. Made by design/icons. Don't edit it.",
    '#include "../../ui/mac/ui_outlines.h"',
    "",
    ...masters.flatMap(numbers),
    "",
    "static const UiOutline codevisor[] = {",
    ...masters.map(entry),
    "};",
    "",
    "UI_OUTLINES(codevisor);",
    ""
  ].join("\n")
}

const idOf = (master: Master): string => master.name.replaceAll(/[-.]/g, "_")

const tenths = (value: number): number => Math.round(value * 10) + 0

const list = (points: ReadonlyArray<{ x: number; y: number }>): string =>
  points.flatMap((p) => [tenths(p.x), tenths(p.y)]).join(",")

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
    `static const int16_t ${idOf(master)}_at[] = { ${list(middle)} };`,
    `static const int16_t ${idOf(master)}_step[] = { ${list(steps)} };`,
    ...(isShaded(master)
      ? [`static const uint8_t ${idOf(master)}_layers[] = { ${covers(master)} };`]
      : [])
  ]
}

const isShaded = (master: Master): boolean => master.layers.some((layer) => layer.percent)
const covers = (master: Master): string =>
  master.layers.map((layer) => layer.percent ?? 100).join(", ")

const entry = (master: Master): string => {
  const side = numberText(GRID * TABLE_UNIT, 2)
  const top = numberText(besideText({ x: 0, y: 0 }, TABLE_UNIT, POINT_SIZE).y, 2)
  const shaded = isShaded(master)
  const letters = master.layers.map((layer) => lettersOf(layer.weights[0]!)).join(shaded ? "|" : "")
  const layers = shaded ? ` .layers = ${idOf(master)}_layers,` : ""
  return `    { .name = "codevisor.${master.name}", .view_box = { 0, ${top}, ${side}, ${side} }, .commands = "${letters}",
      .at_tenths = ${idOf(master)}_at, .step_tenths = ${idOf(master)}_step,${layers} .snaps_to_pixels = true },`
}

const caseOf = (icon: Icon): string =>
  icon.name.replaceAll(/(?:^|-)(.)/g, (_, letter: string) => letter.toUpperCase())

const NAMES_PER_LINE = 8

export const bloodCatalog = (icons: ReadonlyArray<Icon>): string => {
  const cases = icons.map(caseOf)
  const lines = Array.from({ length: Math.ceil(cases.length / NAMES_PER_LINE) }, (_, i) =>
    cases.slice(i * NAMES_PER_LINE, (i + 1) * NAMES_PER_LINE).join(", ")
  )
  return [
    "/// Every icon by name. Made by design/icons. Don't edit it.",
    "namespace codevisor_icons",
    "",
    "@derive(Copy, Eq, Show, std.Variants)",
    "pub enum Icon {",
    ...lines.map((line) => `    ${line}`),
    "}",
    "/// The name that `View.system_symbol` and `kit.Symbol.Custom` take.",
    "@budget(max_heap_allocs: 0)",
    "pub fn Icon.symbol_name(i: Icon) -> str {",
    "    match i {",
    ...icons.map((icon) => `        .${caseOf(icon)} => "codevisor.${icon.name}"`),
    "    }",
    "}",
    ""
  ].join("\n")
}
