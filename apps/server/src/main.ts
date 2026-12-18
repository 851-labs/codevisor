#!/usr/bin/env node
import { reportServerError } from "./infra/diagnostics/server-diagnostics.js"
import { installProcessSafetyNet } from "./process-safety-net.js"
import { makeStartupReporter, parseServeArgs } from "./startup-progress.js"

const USAGE = `codevisor-server — Codevisor server

Usage: codevisor-server [serve] [options]

Options:
  --host <address>         Address to bind (default: 127.0.0.1)
  --port <port>            Pin the listening port exactly (also CODEVISOR_PORT)
  --preferred-port <port>  First port to try without --port (default: 49361); the
                           server reuses its last port, then tries this one and
                           the next 38, then lets the OS pick
  --name <name>            Server display name (default: "Local Codevisor" or hostname)
  --serverId <id>          Server identifier (default: local)
  --auth <none|token>      Token by default on Windows and non-loopback hosts.
                           Direct localhost clients do not need a token.
  --kind <kind>            Server kind
  --direct-path <mode>     Direct LAN path: enabled or disabled (default: enabled)
  --db <path>              Database path (default: canonical data directory)
  --upgrade-status <path>  Data-upgrade status file path
  --startup-status <path>  Startup checkpoint file path
  --boot-id <id>           Unique identity for this server startup
  --app-owned <0|1>        Tie this server to a desktop app
  --owner-pid <pid>        Owning desktop app process identifier
  --service-managed <0|1>  Run as the desktop app's managed background service
  -h, --help               Print this help and exit
`

const args = process.argv.slice(2)
const command = args[0] ?? "serve"
const wantsHelp = command === "help" || args.some((arg) => arg === "--help" || arg === "-h")

if (wantsHelp) {
  console.log(USAGE)
} else if (command !== "serve") {
  console.error(`Unsupported command: ${command}`)
  console.error(USAGE)
  process.exitCode = 1
} else {
  installProcessSafetyNet(process, {
    log: (line) => console.error(line),
    report: (cause, origin) => reportServerError(cause, { component: "process", tags: { origin } }),
    exit: (code) => process.exit(code),
    now: () => performance.now()
  })
  const parsed = parseServeArgs(args.slice(1))
  const startup = makeStartupReporter(parsed)
  startup.checkpoint("loadingRuntime")
  try {
    const { runServe } = await import("./serve.js")
    await runServe(parsed, startup)
  } catch (cause) {
    startup.fail(cause)
    process.exit(1)
  }
}
