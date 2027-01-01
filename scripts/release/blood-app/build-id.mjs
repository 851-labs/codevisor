import { readFileSync, writeFileSync } from "node:fs"

import { commandsOf } from "./mach-o.mjs"

const LC_UUID = 0x1b
const ID_BYTES = 16

export function buildIdOf(program) {
  const file = readFileSync(program)
  const at = placeOfId(file)
  return at === undefined ? undefined : file.toString("hex", at, at + ID_BYTES)
}

export function giveBuildIdOf(source, program) {
  const [from, to] = [readFileSync(source), readFileSync(program)]
  const [given, replaced] = [placeOfId(from), placeOfId(to)]
  if (given === undefined) throw new Error(`${source} has no LC_UUID`)
  if (replaced === undefined) throw new Error(`${program} has no LC_UUID`)
  from.copy(to, replaced, given, given + ID_BYTES)
  writeFileSync(program, to)
}

function placeOfId(file) {
  const command = commandsOf(file).find(({ kind }) => kind === LC_UUID)
  return command === undefined ? undefined : command.at + 8
}
