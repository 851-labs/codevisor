import { numberText } from "../source/exports/master.ts"
import type { Command } from "../source/polygon.ts"

export interface Entry {
  readonly name: string
  readonly side: number
  readonly commands: ReadonlyArray<Command>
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
    ...entries.map(
      (entry) => `static const int16_t ${idOf(entry)}[] = { ${tenths(entry, unit)} };`
    ),
    "",
    `static const UiOutline ${table}[] = {`,
    ...entries.map((entry) => rowOf(entry, unit)),
    "};",
    "",
    `UI_OUTLINES(${table});`,
    ""
  ].join("\n")

const idOf = ({ name }: Entry): string => name.replaceAll(/\W/g, "_")

const rowOf = (entry: Entry, unit: number): string => {
  const side = numberText(entry.side * unit, 2)
  const letters = entry.commands.map(({ letter }) => letter).join("")
  return `    { .name = "${entry.name}", .view_box = { 0, 0, ${side}, ${side} }, .commands = "${letters}", .at_tenths = ${idOf(entry)} },`
}

const tenths = ({ commands }: Entry, unit: number): string =>
  commands
    .flatMap(({ points }) => points.flatMap(({ x, y }) => [x, y]))
    .map((value) => Math.round(value * unit * 10) + 0)
    .join(",")
