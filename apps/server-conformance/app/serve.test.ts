import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { createConnection, createServer, type Server } from "node:net"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { expect, onTestFinished, test, vi } from "vitest"

import { enableCrashReports, openReports, trialEnvironment } from "./stand-in-reports.js"
import { temporaryHome } from "./stand-in-server.js"
import { checkLongCommands } from "./windows-exec.js"
import { windowsServerEnvironment } from "./windows-stand-ins.js"

const binary = process.env["CODEVISOR_BLOOD_SERVER"] ?? ""
const runner = process.env["CODEVISOR_BLOOD_RUNNER"] ?? ""
const resources = resolve(import.meta.dirname, "../../../packages/terminal/resources")
const patience = { interval: 50, timeout: 15_000 }

interface Served {
  readonly child: ChildProcess
  readonly output: () => string
  readonly exit: Promise<number | null>
}

const serve = (
  home: string,
  flags: ReadonlyArray<string> = [],
  env: Readonly<Record<string, string>> = {}
): Served => start(home, ["--db", databaseIn(home), ...flags], env)

const serverEnvironment = (home: string) =>
  process.platform === "win32"
    ? windowsServerEnvironment(home)
    : { PATH: "/usr/bin:/bin", SHELL: "/bin/sh" }

const start = (
  home: string,
  flags: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {}
): Served => {
  const child = spawn(binary, ["serve", "--host", "127.0.0.1", ...flags], {
    env: {
      ...serverEnvironment(home),
      HOME: home,
      TMPDIR: join(home, "tmp"),
      CODEVISOR_BLOOD_RUNNER: runner,
      CODEVISOR_TERMINAL_RESOURCES: resources,
      CODEVISOR_SENTRY_DSN: "",
      CODEVISOR_POSTHOG_HOST: "",
      ...env
    },
    stdio: ["ignore", "pipe", "pipe"]
  })
  let text = ""
  child.stdout?.on("data", (chunk: Buffer) => (text += chunk.toString()))
  child.stderr?.on("data", (chunk: Buffer) => (text += chunk.toString()))
  const exit = new Promise<number | null>((done) => child.once("close", (code) => done(code)))
  onTestFinished(async () => {
    child.kill("SIGKILL")
    await exit
  })
  return { child, output: () => text, exit }
}

const stopServer = async (served: Served, url: string, signal: "SIGTERM" | "SIGINT") => {
  if (process.platform === "win32") {
    const response = await fetch(`${url}/v1/shutdown`, { method: "POST" })
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ ok: true })
    expect(await served.exit).toBe(0)
    return
  }
  served.child.kill(signal)
  expect(await served.exit).toBe(signal === "SIGTERM" ? 143 : 130)
}

const homeWithTmp = (): string => {
  const home = temporaryHome()
  mkdirSync(join(home, "tmp"))
  return home
}

const databaseIn = (home: string): string => join(home, "data/codevisor-server.sqlite")
const stateIn = (home: string, name: string) =>
  JSON.parse(readFileSync(join(home, "data", name), "utf8"))
const freePort = async (): Promise<number> => {
  const { server, port } = await holdPort()
  await new Promise((done) => server.close(done))
  return port
}
const holdPort = (port = 0): Promise<{ readonly server: Server; readonly port: number }> =>
  new Promise((done) => {
    const server = createServer()
    server.listen(port, "127.0.0.1", () => {
      const address = server.address()
      done({ server, port: typeof address === "object" && address !== null ? address.port : 0 })
    })
  })

const ready = async (home: string, served: Served): Promise<string> => {
  await vi.waitFor(() => expect(served.output()).toContain("listening at"), patience)
  return `http://127.0.0.1:${stateIn(home, "server-port.json").port}`
}

test.runIf(process.platform === "win32")(
  "connects the Windows browser host through its manifest",
  async () => {
    const home = homeWithTmp()
    const served = serve(home, ["--preferred-port", String(await freePort())])
    const url = await ready(home, served)
    const manifest = join(home, "Hosts", "com.codevisor.host.json")
    await vi.waitFor(() => expect(existsSync(manifest)).toBe(true), patience)
    const hostManifest: unknown = JSON.parse(readFileSync(manifest, "utf8"))
    if (
      !hostManifest ||
      typeof hostManifest !== "object" ||
      !("path" in hostManifest) ||
      typeof hostManifest.path !== "string"
    )
      throw new Error("Missing native host path")
    const { path } = hostManifest
    const host = spawn(path, [], { env: { ...serverEnvironment(home), HOME: home } })
    const exit = new Promise<number | null>((done) => host.once("close", (code) => done(code)))
    onTestFinished(async () => {
      host.stdin.end()
      await exit
    })
    const messages: unknown[] = []
    let bytes = Buffer.alloc(0)
    host.stdout.on("data", (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk])
      while (bytes.length >= 4) {
        const end = 4 + bytes.readUInt32LE()
        if (bytes.length < end) return
        messages.push(JSON.parse(bytes.toString("utf8", 4, end)))
        bytes = bytes.subarray(end)
      }
    })
    await vi.waitFor(
      () =>
        expect(messages.slice(0, 2)).toEqual([
          { type: "hello", version: 1 },
          { type: "connected" }
        ]),
      patience
    )
    await vi.waitFor(() => expect(messages[2]).toBeTypeOf("string"), patience)
    expect(JSON.parse(String(messages[2]))).toMatchObject({ method: "Target.getTargets" })
    host.stdin.end()
    expect(await exit).toBe(0)
    await stopServer(served, url, "SIGTERM")
  }
)

test.runIf(process.platform === "win32")(
  "verifies the Windows server PID before stopping",
  async () => {
    const home = homeWithTmp()
    const port = await freePort()
    const served = serve(home, ["--preferred-port", String(port)])
    await ready(home, served)
    const data = join(home, "data")
    const env = {
      ...serverEnvironment(home),
      HOME: home,
      CODEVISOR_DATA_DIR: data
    }
    const run = (...args: string[]) =>
      execFileSync(binary, ["cli", ...args], {
        env,
        encoding: "utf8",
        timeout: 20000,
        stdio: "pipe"
      })
    const stale = spawn(process.execPath, ["-e", "process.stdin.resume()"], { env })
    onTestFinished(() => {
      stale.kill()
    })
    const pidFile = join(data, "server.pid")
    writeFileSync(pidFile, String(stale.pid))
    expect(() => run("stop", "--port", String(port))).toThrow(/Cannot verify/)
    expect(readFileSync(pidFile, "utf8")).toBe(String(stale.pid))
    expect(stale.exitCode).toBeNull()
    const idle = createConnection({ host: "127.0.0.1", port })
    onTestFinished(() => {
      idle.destroy()
    })
    idle.write("GET /v1/health HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n")
    await once(idle, "data")
    writeFileSync(pidFile, String(served.child.pid))
    expect(run("stop", "--port", String(port))).toContain("server stopped")
    expect(await served.exit).toBe(0)
    expect(existsSync(pidFile)).toBe(false)
  }
)

test("starts from an empty folder, says so in its status files, and stops cleanly", async () => {
  const home = homeWithTmp()
  const port = await freePort()
  const served = serve(
    home,
    ["--preferred-port", String(port), "--boot-id", "boot-1", "--name", "Desk"],
    {
      CODEVISOR_VERSION: "3.2.1"
    }
  )
  const url = await ready(home, served)

  expect(url).toBe(`http://127.0.0.1:${port}`)
  expect(await (await fetch(`${url}/v1/health`)).json()).toMatchObject({
    ok: true,
    bootId: "boot-1",
    ...(process.platform === "win32" ? { git: "ready" } : {}),
    version: "3.2.1"
  })
  expect(await (await fetch(`${url}/v1/info`)).json()).toMatchObject({
    name: "Desk",
    kind: "local"
  })
  await vi.waitFor(
    () =>
      expect(stateIn(home, "server-startup.json")).toMatchObject({
        bootId: "boot-1",
        stage: "ready",
        state: "ready"
      }),
    patience
  )
  expect(stateIn(home, "data-upgrade.json")).toMatchObject({ bootId: "boot-1", state: "completed" })

  await stopServer(served, url, "SIGTERM")
  expect(existsSync(`${databaseIn(home)}.server-owner.json`)).toBe(false)
  expect(existsSync(`${databaseIn(home)}.lock`)).toBe(false)
})

test("keeps its identity and its port after a restart", async () => {
  const home = homeWithTmp()
  const first = serve(home, ["--preferred-port", String(await freePort())])
  const url = await ready(home, first)
  const before = await (await fetch(`${url}/v1/info`)).json()
  await stopServer(first, url, "SIGINT")

  const second = serve(home, ["--preferred-port", String(await freePort())])
  expect(await ready(home, second)).toBe(url)
  expect((await (await fetch(`${url}/v1/info`)).json()).id).toBe(before.id)
})

test.skipIf(process.platform === "win32")(
  "ends at once when somebody asks for it while it opens its data",
  async () => {
    const home = homeWithTmp()
    const first = serve(home)
    await stopServer(first, await ready(home, first), "SIGTERM")

    const other = new DatabaseSync(databaseIn(home))
    onTestFinished(() => other.close())
    other.exec("begin exclusive")
    const waiting = serve(home)
    await vi.waitFor(
      () =>
        expect(stateIn(home, "server-startup.json")).toMatchObject({
          pid: waiting.child.pid,
          stage: "openingDatabase"
        }),
      patience
    )
    waiting.child.kill("SIGTERM")
    expect(await waiting.exit).toBe(143)
    expect(existsSync(`${databaseIn(home)}.server-owner.json`)).toBe(false)

    other.exec("rollback")
    await ready(home, serve(home))
  }
)

test("refuses a second server on the same data", async () => {
  const home = homeWithTmp()
  const first = serve(home, ["--preferred-port", String(await freePort()), "--boot-id", "first"])
  await ready(home, first)

  const second = serve(home)
  expect(await second.exit).toBe(1)
  expect(second.output()).toContain(
    `Another Codevisor server owns ${databaseIn(home)} (pid ${first.child.pid}, boot first)`
  )
})

test("moves to the next port when the preferred one is taken, but not when it's pinned", async () => {
  const home = homeWithTmp()
  const { server, port } = await holdPort()
  onTestFinished(() => void server.close())

  const pinned = serve(home, ["--port", String(port)])
  expect(await pinned.exit).toBe(1)
  expect(pinned.output()).toContain(`127.0.0.1:${port} already has a listener`)
  expect(stateIn(home, "server-startup.json")).toMatchObject({
    state: "failed",
    stage: "acquiringDatabase"
  })

  const served = serve(home, ["--preferred-port", String(port)])
  expect(await ready(home, served)).not.toBe(`http://127.0.0.1:${port}`)
})

test("leaves with its app and answers a shutdown request with a clean exit", async () => {
  const home = homeWithTmp()
  const app =
    process.platform === "win32"
      ? spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"])
      : spawn("/bin/sleep", ["60"])
  onTestFinished(() => void app.kill("SIGKILL"))
  const owned = serve(home, [
    "--preferred-port",
    String(await freePort()),
    "--app-owned",
    "1",
    "--owner-pid",
    String(app.pid)
  ])
  await ready(home, owned)
  app.kill("SIGKILL")
  expect(await owned.exit).toBe(0)
  expect(owned.output()).toContain(
    `Codevisor host app ${app.pid} exited; stopping its local server`
  )

  const asked = serve(home)
  const url = await ready(home, asked)
  expect((await fetch(`${url}/v1/shutdown`, { method: "POST" })).ok).toBe(true)
  expect(await asked.exit).toBe(0)
})

test("exits when another server takes its data over", async () => {
  const home = homeWithTmp()
  const served = serve(home, ["--preferred-port", String(await freePort())])
  await ready(home, served)
  writeFileSync(
    `${databaseIn(home)}.server-owner.json`,
    JSON.stringify({ bootId: "someone-else", pid: 1 })
  )
  expect(await served.exit).toBe(75)
})

test(
  "answers health and shows why when the data can't be opened",
  { timeout: 30_000 },
  async () => {
    const home = homeWithTmp()
    mkdirSync(join(home, "data"))
    writeFileSync(
      databaseIn(home),
      "this is not a database, only some text that is long enough to be read as one".repeat(20)
    )
    const port = await freePort()
    const served = serve(home, ["--port", String(port), "--boot-id", "broken"])
    await vi.waitFor(
      () =>
        expect(stateIn(home, "data-upgrade.json")).toMatchObject({
          bootId: "broken",
          state: "failed",
          id: "database-startup"
        }),
      patience
    )

    const health = await (await fetch(`http://127.0.0.1:${port}/v1/health`)).json()
    expect(health).toMatchObject({
      ok: false,
      bootId: "broken",
      database: "failed",
      migration: { id: "database-startup" }
    })
    const refused = await fetch(`http://127.0.0.1:${port}/v1/info`)
    expect(refused.status).toBe(503)
    expect(await served.exit).toBe(1)
  }
)

test("explains wrong flags", async () => {
  const home = homeWithTmp()
  const cases = [
    [["--auth", "maybe"], "--auth must be either none or token"],
    [["--kind", "odd"], "--kind must be either local or remote"],
    [["--app-owned", "1"], "An app-owned server requires --owner-pid"],
    [["--port", "99999"], '--port must be a port number from 0 to 65535, not "99999"']
  ] as const
  await Promise.all(
    cases.map(async ([flags, message]) => {
      const served = serve(join(home, flags[0].slice(2)), flags, { HOME: home })
      expect(await served.exit).toBe(1)
      expect(served.output()).toContain(message)
    })
  )
})

const git = (folder: string, ...words: ReadonlyArray<string>) =>
  execFileSync(
    "git",
    ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@example.test", ...words],
    { encoding: "utf8" }
  )

test("moves data, worktrees and skills over from the former app", { timeout: 40_000 }, async () => {
  const home = homeWithTmp()
  const former = join(home, ".herdman/data")
  const first = start(home, [
    "--db",
    join(former, "herdman-server.sqlite"),
    "--port",
    String(await freePort())
  ])
  await vi.waitFor(() => expect(first.output()).toContain("listening at"), patience)
  first.child.kill("SIGTERM")
  await first.exit
  for (const newer of [
    "server-port.json",
    "server-startup.json",
    "codevisor-file-layout-v1.json",
    "skills"
  ])
    rmSync(join(former, newer), { force: true, recursive: true })
  writeFileSync(join(former, "server.log"), "old log")

  const repository = join(home, "repository")
  mkdirSync(repository)
  git(repository, "init", "-b", "main")
  git(repository, "commit", "--allow-empty", "-m", "first")
  mkdirSync(join(home, "herdman/project"), { recursive: true })
  git(repository, "worktree", "add", join(home, "herdman/project/fig"))

  const shared = join(home, ".agents/skills")
  mkdirSync(join(shared, "mine"), { recursive: true })
  writeFileSync(
    join(shared, "mine/SKILL.md"),
    "---\nname: mine\ndescription: My own skill\n---\nHello\n"
  )
  mkdirSync(join(shared, "codevisor"))
  writeFileSync(join(shared, "codevisor/.codevisor-managed-skill"), "codevisor-managed-skill-v1\n")
  mkdirSync(join(home, ".claude/skills"), { recursive: true })
  const link = process.platform === "win32" ? "junction" : "dir"
  for (const skill of ["codevisor", "mine"])
    symlinkSync(join(shared, skill), join(home, ".claude/skills", skill), link)

  const moved = start(home, ["--port", String(await freePort())])
  await vi.waitFor(() => expect(moved.output()).toContain("listening at"), patience)
  const data = join(home, ".codevisor/data")
  expect(existsSync(join(data, "codevisor-server.sqlite"))).toBe(true)
  expect(readFileSync(join(data, "server-herdman.log"), "utf8")).toBe("old log")
  expect(existsSync(join(home, ".herdman/data"))).toBe(false)
  expect(existsSync(join(home, "herdman"))).toBe(false)
  expect(git(join(home, "codevisor/project/fig"), "status", "--short")).toBe("")
  expect(git(repository, "worktree", "list")).toContain("codevisor/project/fig")

  await vi.waitFor(
    () => expect(existsSync(join(data, "skills/mine/SKILL.md"))).toBe(true),
    patience
  )
  expect(existsSync(join(shared, "codevisor"))).toBe(false)
  expect(existsSync(join(shared, "mine/SKILL.md"))).toBe(true)
  expect(readdirSync(join(home, ".claude/skills"))).toEqual(["mine"])
})

test.runIf(process.platform === "win32")(
  "executes long Windows commands without reporting a server fault",
  async () => {
    const reports = await openReports()
    const { faults } = JSON.parse(process.env["BLOOD_SERVER_REPORTING"] ?? "{}")
    const home = homeWithTmp()
    const server = serve(home, [], {
      CODEVISOR_SENTRY_DSN: faults,
      SENTRY_ENVIRONMENT: "development"
    })
    const url = await ready(home, server)
    await enableCrashReports(url)
    await checkLongCommands(url, home)
    await stopServer(server, url, "SIGTERM")
    expect(reports).toEqual([])
  }
)

test("tells what it crashed on at the next start", async () => {
  const reports = await openReports()
  const { faults } = JSON.parse(process.env["BLOOD_SERVER_REPORTING"] ?? "{}")
  const home = homeWithTmp()
  const logs = join(home, "logs")
  mkdirSync(logs)
  const env = trialEnvironment(faults, logs)
  const first = serve(home, [], env)
  const url = await ready(home, first)
  await enableCrashReports(url)
  first.child.kill("SIGKILL")
  await first.exit
  writeFileSync(
    join(logs, "server.log"),
    "ready\nblood trap: bounds_check in server.http.head at http/head.blood:12: index 6 out of bounds for len 2\nbacktrace:\n  #0 server.http.head (0x1)\n  #1 server.http.serve (0x2)\n"
  )

  await ready(home, serve(home, [], env))

  await vi.waitFor(() => expect(reports).toHaveLength(1), patience)
  expect(reports[0]?.parts[2]).toMatchObject({
    release: "codevisor-server@1.2.3-blood-trial",
    environment: "development",
    tags: { component: "process", origin: "trap" },
    exception: {
      values: [
        {
          type: "BloodTrap",
          value: "bounds_check: index 6 out of bounds for len 2",
          stacktrace: {
            frames: [
              { function: "server.http.serve" },
              { function: "server.http.head", filename: "http/head.blood", lineno: 12 }
            ]
          }
        }
      ]
    }
  })
})
