import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { TABLE_UNIT } from "../source/exports/blood.ts"
import type { Command, Point } from "../source/polygon.ts"
import { GRID, MIDDLE_OF_CAPITALS, UNITS_PER_POINT_SIZE } from "../source/render.ts"
import { tableOf } from "./table.ts"
import { everyElement, readXml } from "./xml.ts"

export type Kind = "harness" | "sandbox"
export interface Logo {
  readonly kind: Kind
  readonly id: string
  readonly commands: ReadonlyArray<Command>
}

const CATALOG = join(
  import.meta.dirname,
  "../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/Symbols.xcassets"
)

const PREFIXES: ReadonlyArray<readonly [Kind, string]> = [
  ["harness", "harness-"],
  ["sandbox", "sandbox-vendor-"]
]

export const readBrands = async (): Promise<Logo[]> => {
  const names = (await readdir(CATALOG))
    .filter((folder) => folder.endsWith(".symbolset"))
    .map((folder) => folder.replace(".symbolset", ""))
    .toSorted()
  const found = PREFIXES.flatMap(([kind, prefix]) =>
    names
      .filter((name) => name.startsWith(prefix))
      .map((name) => ({ kind, name, id: name.slice(prefix.length) }))
  )
  return Promise.all(
    found.map(async ({ kind, name, id }) => {
      const source = await readFile(join(CATALOG, `${name}.symbolset`, `${name}.svg`), "utf8")
      return { kind, id, commands: readSymbol(source) }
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

const nameOf = ({ kind, id }: Logo): string => `${kind}.${id}`

export const brandTable = (logos: ReadonlyArray<Logo>): string =>
  tableOf(
    "brand_logos",
    "The logos of harnesses and of those who run sandboxes",
    logos.map((logo) => ({ name: nameOf(logo), side: GRID, layers: [logo.commands] })),
    TABLE_UNIT
  )

export const brandCatalog = (logos: ReadonlyArray<Logo>): string => {
  const finder = (kind: Kind): string[] => [
    "@budget(max_heap_allocs: 0)",
    `pub fn ${kind}(id: str) -> Option<str> {`,
    "    match id {",
    ...logos
      .filter((logo) => logo.kind === kind)
      .map((logo) => `        "${logo.id}" => .Some("${nameOf(logo)}")`),
    "        _ => .None",
    "    }",
    "}"
  ]
  return [
    "/// The name that `View.system_symbol` and `kit.Symbol.Custom` take for each logo. Made by design/icons. Don't edit",
    "/// it.",
    "namespace brand_logos",
    "",
    "/// For the id of a harness. None for one without a logo of its own.",
    ...finder("harness"),
    "/// For the id of who runs a sandbox, as the server calls them. None for one without a logo of its own.",
    ...finder("sandbox"),
    ""
  ].join("\n")
}
