import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const folder = process.env.STAND_IN_CLIPBOARD
const words = process.argv.slice(2)
const target = words[words.indexOf("-t") + 1]
const placeOf = (kind) => join(folder, encodeURIComponent(kind))

const read = () => {
  if (target === "TARGETS")
    return Buffer.from(readdirSync(folder).map(decodeURIComponent).join("\n"))
  if (existsSync(placeOf(target))) return readFileSync(placeOf(target))
  process.stderr.write(`Error: target ${target} not available\n`)
  process.exitCode = 1
  return Buffer.alloc(0)
}

const own = async () => {
  const parts = []
  for await (const part of process.stdin) parts.push(part)
  writeFileSync(placeOf(target), Buffer.concat(parts))
  process.stderr.write("Connected to X server.\nWaiting for selection request number 1\n")
  setInterval(() => undefined, 1000)
}

appendFileSync(`${folder}.log`, `${process.env.DISPLAY} ${words.join(" ")}\n`)
if (words.includes("-o")) process.stdout.write(read())
else if (!words.includes("-version")) await own()
