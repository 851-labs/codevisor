import { spawnSync } from "node:child_process"

import { ensureBlood } from "../packages/devtools/src/blood-artifact.ts"
import { bloodPace, queueThisScript } from "../packages/devtools/src/cpu-queue.ts"

const [first, ...rest] = process.argv.slice(2)
const isPortable = first === "--portable"
const words = isPortable ? rest : process.argv.slice(2)

const compiling = new Set(["bench", "build", "check", "lint", "profile", "run", "test"])
if (compiling.has(words.find((word) => !word.startsWith("-"))))
  await queueThisScript({ pace: bloodPace(words) })

const blood = await ensureBlood(isPortable ? "portable" : "server")
const child = spawnSync(blood.tool, words, {
  stdio: "inherit",
  env: { ...process.env, ...blood.environment }
})
if (child.error) throw child.error
process.exitCode = child.status ?? 1
