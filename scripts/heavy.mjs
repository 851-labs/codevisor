import { parseArgs } from "node:util"

import { paceOf, runHeavy } from "../packages/devtools/src/cpu-queue.ts"

const given = process.argv.slice(2)
const optionNames = new Set(["--short", "--gigabytes"])
const firstWord = given.findIndex((word, at) => {
  const isValue = given[at - 1] === "--gigabytes"
  return !isValue && !optionNames.has(word)
})
const { values } = parseArgs({
  args: given.slice(0, Math.max(firstWord, 0)),
  options: { short: { type: "boolean" }, gigabytes: { type: "string" } }
})
const [command, ...args] = firstWord === -1 ? [] : given.slice(firstWord)
if (command === undefined) {
  console.error(
    "usage: node scripts/heavy.mjs [--short] [--gigabytes <count>] <command> [arguments]"
  )
  process.exitCode = 2
} else {
  const pace = values.short ? "short" : paceOf(command, args)
  const gigabytes = values.gigabytes === undefined ? {} : { gigabytes: Number(values.gigabytes) }
  process.exitCode = await runHeavy(command, args, { pace, ...gigabytes })
}
