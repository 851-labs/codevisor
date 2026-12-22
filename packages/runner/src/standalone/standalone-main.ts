#!/usr/bin/env node
import { readFileSync } from "node:fs"

import { managedWork } from "./managed-work.js"
import { provisionRunner } from "./provision-runner.js"
import { startStandaloneRunner } from "./standalone-runner.js"

const dataDirFlag = process.argv.indexOf("--data-dir")
const dataDir = dataDirFlag === -1 ? undefined : process.argv[dataDirFlag + 1]
if (dataDir === undefined) throw new Error("The standalone runner needs --data-dir")

process.title = "codevisor-runner"
if (process.argv.includes("--saved-work")) {
  await managedWork(dataDir, readFileSync(0, "utf8"))
  process.exit(0)
}
if (process.argv.includes("--provision")) {
  await provisionRunner(dataDir, readFileSync(0, "utf8"))
  process.exit(0)
}
const runner = await startStandaloneRunner({ dataDir })
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void runner.stop().then(() => process.exit(0))
  })
}
