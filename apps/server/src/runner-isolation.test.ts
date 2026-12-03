import { execFileSync, spawn } from "node:child_process"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { connect, createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Effect } from "effect"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { startRunner } from "./runner-boot.js"

const onLinux = process.platform === "linux"

const reportingScript = (reports: string, name: string, then: string): string => `#!/bin/sh
out="${reports}/${name}-$$"
if [ -d /proc/$$/fd ]; then
  for f in /proc/$$/fd/*; do t=$(readlink "$f") && printf 'f%s\\nd%s\\n' "\${f##*/}" "$t"; done > "$out.part"
else
  lsof -nP -a -p $$ -U -F fd > "$out.part"; true
fi
mv "$out.part" "$out"
${then}
`

const descriptors = (listing: string): Map<number, string> => {
  const found = new Map<number, string>()
  let fd: number | undefined
  for (const line of listing.split("\n")) {
    if (line.startsWith("f")) fd = Number(line.slice(1))
    if (line.startsWith("d") && fd !== undefined && /^d(socket:|0x)/.test(line)) {
      found.set(fd, line.slice(1))
    }
  }
  return found
}

const socketsOf = (pid: number): Map<number, string> => {
  if (!onLinux) {
    return descriptors(
      execFileSync("lsof", ["-nP", "-a", "-p", String(pid), "-U", "-F", "fd"]).toString()
    )
  }
  const lines = readdirSync(`/proc/${String(pid)}/fd`).flatMap((fd) => {
    try {
      return [`f${fd}`, `d${readlinkSync(`/proc/${String(pid)}/fd/${fd}`)}`]
    } catch {
      return []
    }
  })
  return descriptors(lines.join("\n"))
}

const inheritableSockets = (pid: number): Array<number> =>
  readdirSync(`/proc/${String(pid)}/fd`).flatMap((entry) => {
    const fd = Number(entry)
    try {
      if (fd <= 2 || !readlinkSync(`/proc/${String(pid)}/fd/${entry}`).startsWith("socket:")) {
        return []
      }
      const info = readFileSync(`/proc/${String(pid)}/fdinfo/${entry}`, "utf8")
      const flags = Number.parseInt(/flags:\s+(\d+)/.exec(info)?.[1] ?? "0", 8)
      return (flags & 0o2000000) === 0 ? [fd] : []
    } catch {
      return []
    }
  })

const runnerPid = (): number => {
  const rows = execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "args="]).toString()
  for (const row of rows.split("\n")) {
    const [pid, ppid, ...args] = row.trim().split(/\s+/)
    if (Number(ppid) === process.pid && args.join(" ").startsWith("codevisor-runner")) {
      return Number(pid)
    }
  }
  throw new Error("The runner process isn't running")
}

const reported = (reports: string, name: string): Promise<Map<number, string>> =>
  vi.waitFor(
    () => {
      const file = readdirSync(reports).find(
        (entry) => entry.startsWith(`${name}-`) && !entry.endsWith(".part")
      )
      if (file === undefined) throw new Error(`${name} hasn't reported yet`)
      return descriptors(readFileSync(join(reports, file), "utf8"))
    },
    { timeout: 20_000, interval: 100 }
  )

const shared = (child: Map<number, string>, held: ReadonlySet<string>): Array<string> =>
  [...child.values()].filter((identity) => held.has(identity))

const workspace = (): { readonly root: string; readonly reports: string; readonly bin: string } => {
  const root = mkdtempSync(join(tmpdir(), "runner-isolation-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const reports = join(root, "reports")
  const bin = join(root, "bin")
  mkdirSync(reports)
  mkdirSync(bin)
  return { root, reports, bin }
}

const executable = (path: string, script: string): string => {
  writeFileSync(path, script)
  chmodSync(path, 0o755)
  return path
}

const connectedPair = async (path: string): Promise<Socket> => {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(path, resolve))
  const socket = connect(path)
  const accepted = await new Promise<Socket>((resolve) => server.once("connection", resolve))
  onTestFinished(() => {
    socket.destroy()
    accepted.destroy()
    server.close()
  })
  return socket
}

describe("the runner's connection to the server", () => {
  it("would be caught if a child process could see it", async () => {
    const { root, reports } = workspace()
    const socket = await connectedPair(join(root, "pair"))
    const script = executable(join(root, "leaky"), reportingScript(reports, "leaky", ""))

    spawn(script, [], { stdio: ["ignore", "ignore", "ignore", socket] })
    const child = await reported(reports, "leaky")

    const held = new Set(socketsOf(process.pid).values())
    expect(shared(child, held)).not.toEqual([])
  })

  it("is never visible to the terminals, shells and harnesses the runner starts", async () => {
    const { root, reports, bin } = workspace()
    const shell = executable(
      join(bin, "login-shell"),
      reportingScript(reports, "shell", "exec /usr/bin/env")
    )
    executable(join(bin, "codex"), reportingScript(reports, "harness", "echo codex-cli 0.0.1"))
    const terminal = executable(join(bin, "terminal"), reportingScript(reports, "terminal", ""))
    const environment = { SHELL: process.env.SHELL, PATH: process.env.PATH }
    process.env.SHELL = shell
    process.env.PATH = `${bin}:${process.env.PATH ?? ""}`
    const runner = startRunner({
      dataDir: join(root, "data"),
      refreshLocalEnvironment: () => Promise.resolve(),
      launchEnvironment: (env) => Promise.resolve(env),
      terminalEnvironment: (env) => env,
      desktopResumed: () => Promise.resolve(),
      onTerminalsRestoring: () => undefined
    })
    onTestFinished(runner.close)
    await runner.started
    Object.assign(process.env, environment)

    await Effect.runPromise(runner.agents.refreshEnvironment)
    await Effect.runPromise(
      runner.terminals.createTerminal({
        sessionId: "isolation",
        cwd: root,
        cols: 80,
        rows: 24,
        shell: terminal
      })
    )
    const children = {
      shell: await reported(reports, "shell"),
      harness: await reported(reports, "harness"),
      terminal: await reported(reports, "terminal")
    }

    const pid = runnerPid()
    const connection = [...socketsOf(pid)].filter(([fd]) => fd > 2)
    expect(connection).not.toEqual([])
    const held = new Set(connection.map(([, identity]) => identity))
    expect({
      shell: shared(children.shell, held),
      harness: shared(children.harness, held),
      terminal: shared(children.terminal, held)
    }).toEqual({ shell: [], harness: [], terminal: [] })
    if (onLinux) {
      expect(inheritableSockets(pid)).toEqual([])
    }
  }, 60_000)
})
