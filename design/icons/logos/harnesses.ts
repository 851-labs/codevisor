import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { TABLE_UNIT } from "../source/exports/blood.ts"
import type { Command, Point } from "../source/polygon.ts"
import { GRID, MIDDLE_OF_CAPITALS, UNITS_PER_POINT_SIZE } from "../source/render.ts"
import { tableOf } from "./table.ts"
import { everyElement, readXml } from "./xml.ts"

export interface Logo {
  readonly id: string
  readonly commands: ReadonlyArray<Command>
}

const CATALOG = join(
  import.meta.dirname,
  "../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/Symbols.xcassets"
)

export const readHarnesses = async (): Promise<Logo[]> => {
  const names = (await readdir(CATALOG)).filter((name) => /^harness-.*\.symbolset$/.test(name))
  return Promise.all(
    names.toSorted().map(async (folder) => {
      const name = folder.replace(".symbolset", "")
      const source = await readFile(join(CATALOG, folder, `${name}.svg`), "utf8")
      return { id: name.replace("harness-", ""), commands: readSymbol(source) }
    })
  )
}

export const readSymbol = (source: string): ReadonlyArray<Command> => {
  const named = new Map(everyElement(readXml(source)).map((one) => [one.attributes["id"], one]))
  const startOf = (id: string): Point => readPoints(named.get(id)!.attributes["d"]!)[0]!
  const [capline, baseline] = [startOf("Capline-M").y, startOf("Baseline-M").y]
  const middle = {
    x: (startOf("left-margin-Regular-M").x + startOf("right-margin-Regular-M").x) / 2,
    y: (capline + baseline) / 2
  }
  const scale = (MIDDLE_OF_CAPITALS * 2) / UNITS_PER_POINT_SIZE / (baseline - capline)
  const onGrid = (p: Point): Point => ({
    x: GRID / 2 + (p.x - middle.x) * scale,
    y: GRID / 2 + (p.y - middle.y) * scale
  })
  return named
    .get("Regular-M")!
    .children.flatMap(({ attributes }) => readPath(attributes["d"]!))
    .map(({ letter, points }) => ({ letter, points: points.map(onGrid) }))
}

const readPath = (source: string): Command[] =>
  Array.from(source.matchAll(/([A-Za-z])([^A-Za-z]*)/g), ([, letter, values]) => {
    if (!isKnown(letter!)) throw new Error(`The path has ${letter}, which no symbol had until now.`)
    return { letter, points: readPoints(values!) }
  })

const readPoints = (source: string): Point[] =>
  Array.from(source.matchAll(/(-?[\d.]+)[\s,]+(-?[\d.]+)/g), ([, x, y]) => ({
    x: Number(x),
    y: Number(y)
  }))

const isKnown = (letter: string): letter is Command["letter"] => "MLCZ".includes(letter)

export const harnessTable = (logos: ReadonlyArray<Logo>): string =>
  tableOf(
    "harness_logos",
    "The logos of the harnesses",
    logos.map(({ id, commands }) => ({ name: `harness.${id}`, side: GRID, layers: [commands] })),
    TABLE_UNIT
  )

export const harnessCatalog = (logos: ReadonlyArray<Logo>): string =>
  [
    "/// The logo of each harness. Made by design/icons. Don't edit it.",
    "namespace harness_logos",
    "",
    "/// The name that `View.system_symbol` and `kit.Symbol.Custom` take, for the id of a harness. None for one without a",
    "/// logo of its own.",
    "@budget(max_heap_allocs: 0)",
    "pub fn symbol_name(id: str) -> Option<str> {",
    "    match id {",
    ...logos.map(({ id }) => `        "${id}" => .Some("harness.${id}")`),
    "        _ => .None",
    "    }",
    "}",
    ""
  ].join("\n")
