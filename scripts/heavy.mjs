import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { paceOf, runHeavy } from "../packages/devtools/src/cpu-queue.ts"
import { isTimeToLook } from "../packages/devtools/src/unused-builds.ts"

const looked = join(homedir(), ".codevisor-development", "unused-builds-looked")

async function removeUnusedBuildsNowAndThen() {
  if (process.env.CI || !(await isTimeToLook(looked))) return

  const script = fileURLToPath(new URL("remove-unused-builds.mjs", import.meta.url))
  const cleanup = spawn(process.execPath, [script], { detached: true, stdio: "ignore" })
  cleanup.on("error", () => {})
  cleanup.unref()
}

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
  await removeUnusedBuildsNowAndThen().catch(() => {})
}
