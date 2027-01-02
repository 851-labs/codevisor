import { spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, readFileSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { join, resolve } from "node:path"

import { expect, onTestFinished, vi } from "vitest"

import { temporaryHome } from "./stand-in-server.js"
import { windowsServerEnvironment } from "./windows-stand-ins.js"

export const binary = process.env["CODEVISOR_BLOOD_SERVER"] ?? ""
const runner = process.env["CODEVISOR_BLOOD_RUNNER"] ?? ""
const resources = resolve(import.meta.dirname, "../../../packages/terminal/resources")
export const patience = { interval: 50, timeout: 15_000 }

interface Served {
  readonly child: ChildProcess
  readonly output: () => string
  readonly exit: Promise<number | null>
}

export const serve = (
  home: string,
  flags: ReadonlyArray<string> = [],
  env: Readonly<Record<string, string>> = {}
): Served => start(home, ["--db", databaseIn(home), ...flags], env)

export const serverEnvironment = (home: string) =>
  process.platform === "win32"
    ? windowsServerEnvironment(home)
    : { PATH: "/usr/bin:/bin", SHELL: "/bin/sh" }

export const start = (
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

export const stopServer = async (served: Served, url: string, signal: "SIGTERM" | "SIGINT") => {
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

export const homeWithTmp = (): string => {
  const home = temporaryHome()
  mkdirSync(join(home, "tmp"))
  return home
}

export const databaseIn = (home: string): string => join(home, "data/codevisor-server.sqlite")
export const stateIn = (home: string, name: string) =>
  JSON.parse(readFileSync(join(home, "data", name), "utf8"))
export const freePort = async (): Promise<number> => {
  const { server, port } = await holdPort()
  await new Promise((done) => server.close(done))
  return port
}
export const holdPort = (port = 0): Promise<{ readonly server: Server; readonly port: number }> =>
  new Promise((done) => {
    const server = createServer()
    server.listen(port, "127.0.0.1", () => {
      const address = server.address()
      done({ server, port: typeof address === "object" && address !== null ? address.port : 0 })
    })
  })

export const ready = async (home: string, served: Served): Promise<string> => {
  await vi.waitFor(() => expect(served.output()).toContain("listening at"), patience)
  return `http://127.0.0.1:${stateIn(home, "server-port.json").port}`
}
