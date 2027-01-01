import { readFileSync, writeFileSync } from "node:fs"

const FUNCTION_OF_MAP = /^ 0001:[0-9a-f]{8}\s+(\S+)\s+([0-9a-f]{16})\s/
const OURS = /^(client|ui|kit|std)\.[A-Za-z0-9_.]+$|^(blood_|__blood_trap|cv_)[A-Za-z0-9_]+$|^main$/

export function functionNames(map, imageBase) {
  const names = new Map()
  for (const line of map.split(/\r?\n/)) {
    const found = FUNCTION_OF_MAP.exec(line)
    if (!found) continue
    const address = Number(BigInt(`0x${found[2]}`) - imageBase)
    if (!names.has(address)) names.set(address, readable(found[1]))
  }
  return [...names].toSorted(([a], [b]) => a - b)
}

export function readable(symbol) {
  const qualified = /^blood\$[^$]*?_((?:client|ui|kit|std)\.[^$]+)/.exec(symbol)?.[1] ?? symbol
  return OURS.test(qualified) ? qualified : ""
}

export function namesFile(names, image) {
  const kept = names.filter(([, name], index) => name || names[index - 1]?.[1])
  const lines = kept.map(([address, name]) => `${address.toString(16)} ${name}`)
  return `${[`codevisor-names ${image.entry.toString(16)} ${image.size.toString(16)}`, ...lines].join("\n")}\n`
}

export function imageOf(program) {
  const header = program.readUInt32LE(60) + 24
  return {
    base: program.readBigUInt64LE(header + 24),
    entry: program.readUInt32LE(header + 16),
    size: program.readUInt32LE(header + 56)
  }
}

export function writeNames(mapPath, programPath, namesPath) {
  const image = imageOf(readFileSync(programPath))
  const names = functionNames(readFileSync(mapPath, "utf8"), image.base)
  writeFileSync(namesPath, namesFile(names, image))
}
