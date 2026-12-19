#!/usr/bin/env node
import { hostname } from "node:os"

import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, Option } from "effect"
import { Command, Flag, Prompt } from "effect/unstable/cli"

import { bundledVersion } from "./bundled-version.js"
import { makeDeps } from "./cli-deps.js"
import { authLoginCommand } from "./cli/cloud-auth.js"
import { offerDesktop } from "./cli/desktop-offer.js"
import { mcpCommand, type McpSession } from "./cli/mcp.js"
import { setupCommand, type SetupDeps } from "./cli/setup.js"
import {
  logsCommand,
  restartCommand,
  startCommand,
  statusCommand,
  stopCommand,
  tokenCommand,
  updateCommand,
  type CliDeps
} from "./cli/support.js"
import {
  makeAuthCommand,
  makeDesktopCommand,
  makeFlagsCommand,
  makeMachinesCommand,
  optionalString,
  portFlag,
  runPrompt,
  runPromptOr
} from "./cli/wiring.js"
import { runDesktop } from "./desktop/desktop-runner.js"
import { systemDesktopSystem } from "./desktop/desktop-system.js"
import { resolveDataDir } from "./infra/data-dir.js"

const runCli = (command: (deps: CliDeps) => Promise<number>): Effect.Effect<void> =>
  Effect.promise(async () => {
    process.exitCode = await command(makeDeps())
  })

const serve = Command.make(
  "serve",
  {
    host: optionalString("host", "Bind address (default 127.0.0.1)"),
    port: optionalString(
      "port",
      "Pin the listening port exactly (default: last port used, else 49361, else the next free port up to 49399)"
    ),
    preferredPort: optionalString(
      "preferred-port",
      "First port to try when --port is not given (default 49361)"
    ),
    serverId: optionalString("serverId", "Stable server identifier (default local)"),
    auth: optionalString(
      "auth",
      "Use none or token. Windows and non-loopback hosts default to token."
    ),
    kind: optionalString("kind", "Server kind: local or remote"),
    directPath: optionalString(
      "direct-path",
      "Direct LAN path: enabled or disabled (default enabled)"
    ),
    name: optionalString("name", "Display name shown in clients"),
    db: optionalString("db", "SQLite database path (default ~/.codevisor/data)"),
    upgradeStatus: optionalString("upgrade-status", "Data-upgrade progress sidecar path"),
    bootId: optionalString("boot-id", "Unique identity for this server startup"),
    appOwned: optionalString("app-owned", "Whether a desktop app owns this server (0 or 1)"),
    ownerPid: optionalString("owner-pid", "Owning desktop app process identifier"),
    version: optionalString("version", "Advertised server version")
  },
  (config) =>
    Effect.promise(async () => {
      const entries: Array<readonly [string, Option.Option<string>]> = [
        ["host", config.host],
        ["port", config.port],
        ["preferred-port", config.preferredPort],
        ["serverId", config.serverId],
        ["auth", config.auth],
        ["kind", config.kind],
        ["direct-path", config.directPath],
        ["name", config.name],
        ["db", config.db],
        ["upgrade-status", config.upgradeStatus],
        ["boot-id", config.bootId],
        ["app-owned", config.appOwned],
        ["owner-pid", config.ownerPid],
        ["version", config.version]
      ]
      const args: Record<string, string> = {}
      for (const [key, value] of entries) {
        if (Option.isSome(value)) args[key] = value.value
      }
      const { runServe } = await import("./serve.js")
      return runServe(args)
    })
).pipe(Command.withDescription("Run the Codevisor server in the foreground"))

const start = Command.make("start", { port: portFlag }, ({ port }) =>
  runCli((deps) => startCommand(deps, { port: Option.getOrUndefined(port) }))
).pipe(Command.withDescription("Start the Codevisor server (systemd unit or background process)"))

const stop = Command.make("stop", { port: portFlag }, ({ port }) =>
  runCli((deps) => stopCommand(deps, { port: Option.getOrUndefined(port) }))
).pipe(Command.withDescription("Stop the Codevisor server"))

const restart = Command.make("restart", { port: portFlag }, ({ port }) =>
  runCli((deps) => restartCommand(deps, { port: Option.getOrUndefined(port) }))
).pipe(Command.withDescription("Restart the Codevisor server"))

const status = Command.make(
  "status",
  {
    port: portFlag,
    json: Flag.boolean("json").pipe(Flag.withDescription("Print machine-readable JSON"))
  },
  ({ json, port }) =>
    runCli((deps) => statusCommand(deps, { json, port: Option.getOrUndefined(port) }))
).pipe(Command.withDescription("Show server status, machine manifest, and harness readiness"))

const token = Command.make(
  "token",
  {
    port: portFlag,
    rotate: Flag.boolean("rotate").pipe(
      Flag.withDescription("Replace the token; scripts using the old one must be updated")
    )
  },
  ({ port, rotate }) =>
    runCli((deps) => tokenCommand(deps, { port: Option.getOrUndefined(port), rotate }))
).pipe(
  Command.withDescription(
    "Print this machine's API connection token for scripts (stable until rotated)"
  )
)

const update = Command.make(
  "update",
  {
    port: portFlag,
    alpha: Flag.boolean("alpha").pipe(
      Flag.withDescription("Include Alpha releases when checking for updates")
    )
  },
  ({ port, alpha }) =>
    runCli((deps) => updateCommand(deps, { port: Option.getOrUndefined(port), alpha }))
).pipe(Command.withDescription("Update the Codevisor server to the latest release"))

const logs = Command.make(
  "logs",
  {
    follow: Flag.boolean("follow").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("Keep streaming new log lines")
    )
  },
  ({ follow }) => runCli((deps) => logsCommand(deps, { follow }))
).pipe(Command.withDescription("Show server logs (journalctl or the log file)"))

const stdioSession = (): McpSession => ({
  input: process.stdin,
  output: process.stdout,
  disconnected: new Promise((resolve) => {
    const finish = () => {
      process.stdin.destroy()
      resolve()
    }
    process.stdin.once("end", finish)
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, finish)
  })
})

const mcp = Command.make(
  "mcp",
  {
    port: portFlag,
    project: optionalString(
      "project",
      "A project name or id: its plugins and skills join the tools, and agents.start defaults to it"
    )
  },
  ({ port, project }) =>
    runCli((deps) =>
      mcpCommand(deps, stdioSession(), {
        port: Option.getOrUndefined(port),
        project: Option.getOrUndefined(project)
      })
    )
).pipe(
  Command.withDescription(
    "Serve this machine's Codevisor tools (agents, bots, browser, plugins, skills) to an MCP client over stdio"
  )
)

const askOrNo = (question: string): Promise<boolean> =>
  runPromptOr(Prompt.confirm({ message: question, initial: false }), false)

const answerIfAny = (question: string): Promise<boolean | undefined> =>
  runPromptOr<boolean | undefined>(Prompt.confirm({ message: question, initial: false }), undefined)

const makeSetupDeps = (): SetupDeps => {
  const deps = makeDeps()
  const isInteractive = process.stdin.isTTY && process.stdout.isTTY
  return {
    ...deps,
    isInteractive,
    cloudLogin: (port) => authLoginCommand(deps, { port, machineName: hostname() }),
    offerDesktop: async (options) =>
      offerDesktop(
        {
          ...deps,
          isInteractive,
          confirm: askOrNo,
          answer: answerIfAny,
          system: systemDesktopSystem()
        },
        options
      )
  }
}

const setup = Command.make("setup", { port: portFlag }, ({ port }) =>
  Effect.promise(async () => {
    process.exitCode = await setupCommand(makeSetupDeps(), { port: Option.getOrUndefined(port) })
  })
).pipe(
  Command.withDescription("Onboard this machine: start the server and sign it into Codevisor Cloud")
)

const desktop = makeDesktopCommand(
  (command) =>
    Effect.promise(async () => {
      process.exitCode = await command({
        ...makeDeps(),
        isInteractive: process.stdin.isTTY && process.stdout.isTTY,
        confirm: (question) => runPrompt(Prompt.confirm({ message: question, initial: false })),
        system: systemDesktopSystem()
      })
    }),
  (dataDir) =>
    Effect.uninterruptible(
      Effect.promise(async () =>
        process.exit(await runDesktop(dataDir ?? resolveDataDir(), (line) => console.log(line)))
      )
    )
)

const auth = makeAuthCommand(runCli)
const machines = makeMachinesCommand(runCli)
const flags = makeFlagsCommand(runCli)

const root = Command.make("codevisor").pipe(
  Command.withDescription("Control the Codevisor server on this machine"),
  Command.withSubcommands([
    serve,
    setup,
    auth,
    machines,
    desktop,
    flags,
    start,
    stop,
    restart,
    status,
    token,
    mcp,
    update,
    logs
  ])
)

const program = Command.run(root, {
  version: bundledVersion() ?? "0.0.0-dev"
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
