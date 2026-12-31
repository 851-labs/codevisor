import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { ensureBlood } from "../../../packages/devtools/src/blood-artifact.ts"
import { buildApp } from "./build-app.mjs"

const { values } = parseArgs({
  options: { dev: { type: "boolean" }, "build-only": { type: "boolean" } }
})
const folder = resolve(import.meta.dirname, "../../../tmp/blood")
mkdirSync(folder, { recursive: true })
const output = mkdtempSync(join(folder, "local-"))
const blood = await ensureBlood("mac")
Object.assign(process.env, blood.environment)
const contents = await buildApp(output, {
  dev: values.dev,
  env: { BLOOD_BIN: blood.tool, GITHUB_RUN_NUMBER: "1", GITHUB_RUN_ATTEMPT: "1" }
})
const app = resolve(contents, "..")
execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", app], { stdio: "inherit" })
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" })
const executable = join(contents, "MacOS/Codevisor Blood")
console.log(
  "Ad hoc build. The installed client requires a verified Developer ID for local connections."
)
console.log(executable)
if (!values["build-only"]) {
  const child = spawnSync(executable, [], { stdio: "inherit" })
  if (child.error) throw child.error
  process.exitCode = child.status ?? 1
}
