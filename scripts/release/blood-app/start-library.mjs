import { readFileSync, writeFileSync } from "node:fs"

import { addCommand, commandsOf } from "./mach-o.mjs"

const LC_LOAD_DYLIB = 0xc
const NAME_AT = 24
const ANY_TIME = 2
const VERSION_1 = 0x10000

export const BROWSER_KEY_LIBRARY = "@executable_path/../Frameworks/CodevisorBrowserStorage.dylib"

export function startLibrariesOf(program) {
  const file = readFileSync(program)
  return commandsOf(file)
    .filter(({ kind }) => kind === LC_LOAD_DYLIB)
    .map(({ at, size }) => {
      const name = file.subarray(at + file.readUInt32LE(at + 8), at + size)
      return name.toString("utf8", 0, name.indexOf(0))
    })
}

export function loadAtStart(program, library) {
  if (startLibrariesOf(program).includes(library)) return
  const file = readFileSync(program)
  addCommand(file, loading(library))
  writeFileSync(program, file)
}

function loading(library) {
  const name = Buffer.from(`${library}\0`)
  const command = Buffer.alloc(Math.ceil((NAME_AT + name.length) / 8) * 8)
  for (const [index, value] of [
    LC_LOAD_DYLIB,
    command.length,
    NAME_AT,
    ANY_TIME,
    VERSION_1,
    VERSION_1
  ].entries())
    command.writeUInt32LE(value, index * 4)
  name.copy(command, NAME_AT)
  return command
}
