import type { TerminalSpawnRequest } from "./types.js"

const POSITION_QUERY = "\u001b[6n"

export const conptyOutput = (
  cursor: NonNullable<TerminalSpawnRequest["initialCursor"]>,
  write: (data: string) => void,
  output: (data: string) => void
): ((data: string) => void) => {
  let prefix: string | undefined = ""
  return (data) => {
    if (prefix === undefined) return output(data)
    const first = prefix + data
    if (first.length < POSITION_QUERY.length && POSITION_QUERY.startsWith(first)) {
      prefix = first
      return
    }
    prefix = undefined
    if (!first.startsWith(POSITION_QUERY)) return output(first)
    write(`\u001b[${cursor.row};${cursor.column}R`)
    if (first.length > POSITION_QUERY.length) output(first.slice(POSITION_QUERY.length))
  }
}
