import { readFileSync, writeFileSync } from "node:fs"

const MACH_O_64 = 0xfeedfacf
const LC_UUID = 0x1b
const HEADER_BYTES = 32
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
  if (file.length < HEADER_BYTES || file.readUInt32LE(0) !== MACH_O_64) return undefined
  const count = file.readUInt32LE(16)
  let at = HEADER_BYTES
  for (let index = 0; index < count; index += 1) {
    if (file.readUInt32LE(at) === LC_UUID) return at + 8
    at += file.readUInt32LE(at + 4)
  }
  return undefined
}
