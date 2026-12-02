import { runOps } from "./cli.js"

process.exitCode = await runOps(process.argv.slice(2), process.env)
