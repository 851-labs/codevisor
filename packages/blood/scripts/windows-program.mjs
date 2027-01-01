import { closeSync, openSync, readSync, writeSync } from "node:fs"

const PE_HEADER_AT = 0x3c
const SUBSYSTEM_AT = 0x5c
const WINDOWED = 2
const CONSOLE = 3

export function openWithoutConsole(program) {
  const file = openSync(program, "r+")
  try {
    const at = read(file, PE_HEADER_AT, 4).readUInt32LE() + SUBSYSTEM_AT
    const subsystem = read(file, at, 2).readUInt16LE()
    if (subsystem !== WINDOWED && subsystem !== CONSOLE) throw new Error(`${program} is no program of Windows`)
    writeSync(file, Buffer.from([WINDOWED, 0]), 0, 2, at)
  } finally {
    closeSync(file)
  }
}

function read(file, at, length) {
  const bytes = Buffer.alloc(length)
  readSync(file, bytes, 0, length, at)
  return bytes
}
