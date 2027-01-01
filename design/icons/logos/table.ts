import { numberText } from "../source/exports/master.ts"
import type { Command } from "../source/polygon.ts"

export type Field = "layers" | "inks" | "fades" | "meshes"
export interface Entry {
  readonly name: string
  readonly side: number
  readonly layers: ReadonlyArray<ReadonlyArray<Command>>
  readonly fields?: Readonly<Partial<Record<Field, string>>>
  readonly meshes?: ReadonlyArray<string>
}

export const tableOf = (
  table: string,
  title: string,
  entries: ReadonlyArray<Entry>,
  unit: number
): string =>
  [
    `// ${title}, by names that macOS doesn't know. Made by design/icons. Don't edit it.`,
    '#include "../../ui/mac/ui_outlines.h"',
    "",
    ...entries.flatMap((entry) => arraysOf(entry, unit)),
    "",
    `static const UiOutline ${table}[] = {`,
    ...entries.map((entry) => rowOf(entry, unit)),
    "};",
    "",
    `UI_OUTLINES(${table});`,
    ""
  ].join("\n")

export const meshName = (name: string, at: number): string => `${idOf(name)}_mesh_${at}`

const TYPES: Readonly<Record<Field, string>> = {
  layers: "uint8_t",
  inks: "uint32_t",
  fades: "UiOutlineFade",
  meshes: "UiOutlineMesh"
}

const idOf = (name: string): string => name.replaceAll(/\W/g, "_")

const FIELDS: ReadonlyArray<Field> = ["layers", "inks", "fades", "meshes"]
const fieldsOf = ({ fields = {} }: Entry): [Field, string][] =>
  FIELDS.flatMap((field): [Field, string][] => (fields[field] ? [[field, fields[field]]] : []))

const arraysOf = (entry: Entry, unit: number): string[] => [
  `static const int16_t ${idOf(entry.name)}_at[] = { ${tenths(entry, unit)} };`,
  ...(entry.meshes ?? []).map(
    (inks, at) => `static const uint32_t ${meshName(entry.name, at)}[] = { ${inks} };`
  ),
  ...fieldsOf(entry).map(
    ([field, values]) =>
      `static const ${TYPES[field]} ${idOf(entry.name)}_${field}[] = { ${values} };`
  )
]

const rowOf = (entry: Entry, unit: number): string => {
  const side = numberText(entry.side * unit, 2)
  const layers = entry.layers.map((commands) => commands.map(({ letter }) => letter).join(""))
  const said = [
    `.name = "${entry.name}"`,
    `.view_box = { 0, 0, ${side}, ${side} }`,
    `.commands = "${layers.join("|")}"`,
    `.at_tenths = ${idOf(entry.name)}_at`,
    ...fieldsOf(entry).map(([field]) => `.${field} = ${idOf(entry.name)}_${field}`)
  ]
  return `    { ${said.join(", ")} },`
}

const tenths = ({ layers }: Entry, unit: number): string =>
  layers
    .flatMap((commands) => commands.flatMap(({ points }) => points.flatMap(({ x, y }) => [x, y])))
    .map((value) => Math.round(value * unit * 10) + 0)
    .join(",")
