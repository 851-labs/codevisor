#!/usr/bin/env node
import { execFileSync } from "node:child_process"

const PROGRAMS = ["bin/Codevisor.exe", "bin/codevisor-server.exe", "libexec/codevisor-update.exe"]
const MOST_BYTES = 1024 ** 3
const OPTIONAL_HEADER = 24
const DIRECTORIES = 112
const CERTIFICATES = 4

export function hasSignature(program) {
  if (program.length < 64 || program.toString("latin1", 0, 2) !== "MZ") return false
  const header = program.readUInt32LE(60)
  const entry = header + OPTIONAL_HEADER + DIRECTORIES + CERTIFICATES * 8
  if (program.length < entry + 8 || program.toString("latin1", header, header + 2) !== "PE")
    return false
  const [start, size] = [program.readUInt32LE(entry), program.readUInt32LE(entry + 4)]
  return start > 0 && size > 0 && start + size <= program.length
}

export function unsignedPrograms(archive) {
  const names = execFileSync("tar", ["-tzf", archive], { encoding: "utf8", maxBuffer: MOST_BYTES })
    .split("\n")
    .map((name) => name.trim())
  return PROGRAMS.filter((program) => {
    const name = names.find((one) => one.endsWith(`/${program}`))
    if (name === undefined) return true
    return !hasSignature(
      execFileSync("tar", ["-xOzf", archive, name], { encoding: "buffer", maxBuffer: MOST_BYTES })
    )
  })
}

if (process.argv[1] === import.meta.filename) {
  const unsigned = unsignedPrograms(process.argv[2])
  if (unsigned.length > 0) {
    console.error(
      `${process.argv[2]} can't be released without a signature: ${unsigned.join(", ")}`
    )
    process.exitCode = 1
  }
}
