#!/usr/bin/env node
import { parentTransport } from "./process-transport.js"
import { runRunnerProcess } from "./runner-process.js"

process.title = "codevisor-runner"
await runRunnerProcess(parentTransport())
process.exit(0)
