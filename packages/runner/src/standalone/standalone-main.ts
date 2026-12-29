#!/usr/bin/env node
import { readFileSync } from "node:fs"

import { restoreLegacyWork } from "./managed-work.js"
import { provisionRunner } from "./provision-runner.js"
import { activationHandshake } from "./runner-activation.js"
import { activateRunner, listenForUpdate } from "./runner-update.js"
import { readStandaloneConfig } from "./standalone-config.js"
import { startStandaloneRunner, type ServeManagedMachine } from "./standalone-runner.js"

export const runManagedMachine = async (serve: ServeManagedMachine) => {
  const dataDirFlag = process.argv.indexOf("--data-dir")
  const dataDir = dataDirFlag === -1 ? undefined : process.argv[dataDirFlag + 1]
  if (dataDir === undefined) throw new Error("The standalone runner needs --data-dir")

  process.title = "codevisor-runner"
  if (process.argv.includes("--saved-work")) {
    await restoreLegacyWork(dataDir, readFileSync(0, "utf8"))
    process.exit(0)
  }
  if (process.argv.includes("--provision")) {
    await provisionRunner(dataDir, readFileSync(0, "utf8"))
    process.exit(0)
  }
  const update = process.argv.indexOf("--activate-update")
  if (update !== -1) {
    const [stage, deviceId, idle, version] = process.argv.slice(update + 1)
    if (!stage || !deviceId || !version) throw new Error("Missing staged update")
    const installed = await activateRunner(dataDir, stage, deviceId, idle === "idle", version)
    process.exit(installed ? 0 : 75)
  }
  const activation = process.argv.includes("--verify-update") ? activationHandshake() : undefined
  const runner = await startStandaloneRunner({
    serve,
    dataDir,
    waitForConnection: true,
    ...(activation && { onState: activation.onState, committed: activation.committed })
  })
  if (readStandaloneConfig(dataDir).project) {
    await listenForUpdate(dataDir, async () => {
      await runner.pauseForUpdate()
      await runner.stop()
    })
  }
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void runner.stop().then(() => process.exit(0))
    })
  }
}
