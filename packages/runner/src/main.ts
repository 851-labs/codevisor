#!/usr/bin/env node
import { exitWithoutWaitingForTerminalThreads } from "./exiting.js"
import { parentTransport } from "./process-transport.js"
import { runRunnerProcess } from "./runner-process.js"

const dataDirFlag = process.argv.indexOf("--data-dir")
const dataDir = dataDirFlag === -1 ? undefined : process.argv[dataDirFlag + 1]
if (dataDir === undefined) throw new Error("The runner needs --data-dir")

process.title = "codevisor-runner"
await runRunnerProcess(parentTransport(), dataDir)
exitWithoutWaitingForTerminalThreads(0)
