import { bloodPace, runHeavy } from "../packages/devtools/src/cpu-queue.ts"

const given = process.argv.slice(2)
const isShort = given[0] === "--short"
const [command, ...args] = isShort ? given.slice(1) : given
if (command === undefined) {
  console.error("usage: node scripts/heavy.mjs [--short] <command> [arguments]")
  process.exitCode = 2
} else
  process.exitCode = await runHeavy(command, args, {
    pace:
      isShort || (/(^|\/)blood(\.exe)?$/.test(command) && bloodPace(args) === "short")
        ? "short"
        : "long"
  })
