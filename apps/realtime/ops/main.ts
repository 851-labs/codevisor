import { runCutover } from "./cli.js"

process.exitCode = await runCutover(process.argv.slice(2), process.env)
