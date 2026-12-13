#!/usr/bin/env node
import { startStandaloneRunner } from "./standalone-runner.js"

const dataDirFlag = process.argv.indexOf("--data-dir")
const dataDir = dataDirFlag === -1 ? undefined : process.argv[dataDirFlag + 1]
if (dataDir === undefined) throw new Error("The standalone runner needs --data-dir")

process.title = "codevisor-runner"
const runner = await startStandaloneRunner({ dataDir })
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void runner.stop().then(() => process.exit(0))
  })
}
