import { spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join, resolve } from "node:path"

import { onTestFinished } from "vitest"

import { shaped } from "./reading.js"
import { temporaryHome } from "./stand-in-server.js"

export const binary = process.env["CODEVISOR_BLOOD_SERVER"] ?? ""
const runner = process.env["CODEVISOR_BLOOD_RUNNER"] ?? ""
const resources = resolve(import.meta.dirname, "../../../packages/terminal/resources")

const HEALTH = "GET /v1/health"
const HEALTHY = { status: 200, body: { ok: true, bootId: "stand-in" } }

interface Ran {
  readonly code: number | null
  readonly out: string
  readonly err: string
}

export const homeWithTmp = (): string => {
  const home = temporaryHome()
  mkdirSync(join(home, "tmp"))
  return home
}

export const open = (
  words: ReadonlyArray<string>,
  home: string,
  env: Readonly<Record<string, string>> = {}
): ChildProcess =>
  spawn(binary, ["cli", ...words], {
    env: {
      PATH: "/usr/bin:/bin",
      HOME: home,
      SHELL: "/bin/sh",
      TMPDIR: join(home, "tmp"),
      CODEVISOR_BLOOD_RUNNER: runner,
      CODEVISOR_TERMINAL_RESOURCES: resources,
      CODEVISOR_VERSION: "3.2.1",
      ...env
    },
    stdio: ["pipe", "pipe", "pipe"]
  })

export const codevisor = (
  words: ReadonlyArray<string>,
  {
    home = homeWithTmp(),
    env = {},
    input = ""
  }: { home?: string; env?: Record<string, string>; input?: string } = {}
): Promise<Ran> =>
  new Promise((done) => {
    const child = open(words, home, env)
    const said = { out: "", err: "" }
    child.stdout?.on("data", (chunk: Buffer) => (said.out += chunk.toString()))
    child.stderr?.on("data", (chunk: Buffer) => (said.err += chunk.toString()))
    child.once("close", (code) => done({ code, ...said }))
    child.stdin?.on("error", () => undefined)
    child.stdin?.end(input)
  })

export const answering = async (answers: Record<string, { status: number; body: unknown }>) => {
  const asked: Array<{ route: string; body: unknown }> = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      const route = `${request.method} ${request.url}`
      const text = Buffer.concat(chunks).toString()
      const isLook = route === HEALTH
      if (!isLook) asked.push({ route, body: text === "" ? undefined : JSON.parse(text) })
      const usual = isLook ? HEALTHY : { status: 404, body: { error: "Nothing here" } }
      const answer = answers[route] ?? usual
      response
        .writeHead(answer.status, { "content-type": "application/json" })
        .end(JSON.stringify(answer.body))
    })
  })
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready))
  onTestFinished(() => void server.close())
  const address = server.address()
  return { asked, port: String(typeof address === "object" && address !== null ? address.port : 0) }
}

export const homeOfServer = async (port: string): Promise<string> => {
  const home = homeWithTmp()
  await writeStart(port, join(home, ".codevisor/data"))
  return home
}

export const writeStart = async (port: number | string, data: string): Promise<void> => {
  const answer = await fetch(`http://127.0.0.1:${port}/v1/health`)
  const { bootId } = shaped<{ bootId: string }>(await answer.json())
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, "server-port.json"), JSON.stringify({ port: Number(port), bootId }))
}
