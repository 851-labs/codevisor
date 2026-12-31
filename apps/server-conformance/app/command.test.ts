import { spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"

import { jsonRequest, makeServices, startWithApp } from "@codevisor/server/src/test-support.js"
import { expect, onTestFinished, test, vi } from "vitest"

import { type JsonFields, parsed } from "./reading.js"
import { openCloud, SESSION_TOKEN } from "./stand-in-cloud.js"
import { setForTest, temporaryHome } from "./stand-in-server.js"
import { startMachine } from "./tool-machine.js"

const binary = process.env["CODEVISOR_BLOOD_SERVER"] ?? ""
const runner = process.env["CODEVISOR_BLOOD_RUNNER"] ?? ""
const resources = resolve(import.meta.dirname, "../../../packages/terminal/resources")
const PATIENCE = { interval: 25, timeout: 15_000 }

interface Ran {
  readonly code: number | null
  readonly out: string
  readonly err: string
}

const homeWithTmp = (): string => {
  const home = temporaryHome()
  mkdirSync(join(home, "tmp"))
  return home
}

const open = (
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

const codevisor = (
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

const answering = async (answers: Record<string, { status: number; body: unknown }>) => {
  const asked: Array<{ route: string; body: unknown }> = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      const route = `${request.method} ${request.url}`
      const text = Buffer.concat(chunks).toString()
      asked.push({ route, body: text === "" ? undefined : JSON.parse(text) })
      const answer = answers[route] ?? { status: 404, body: { error: "Nothing here" } }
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

test("explains itself and refuses words it doesn't know", async () => {
  const help = await codevisor([])
  const login = await codevisor(["auth", "login", "--help"])
  const typo = await codevisor(["statu"])
  const flag = await codevisor(["status", "--jso"])
  const lonely = await codevisor(["machines", "remove"])
  const port = await codevisor(["start", "--port"])

  expect(help).toMatchObject({ code: 0, err: "" })
  expect(help.out).toContain("USAGE\n  codevisor <subcommand> [flags]")
  expect(help.out).toContain(
    "  status      Show server status, machine manifest, and harness readiness"
  )
  expect(login.out).toContain(
    "  --name string      Display name for this machine (defaults to the hostname)"
  )
  expect(typo).toMatchObject({
    code: 1,
    err: '\nERROR\n  Unknown subcommand "statu" for "codevisor"\n\n  Did you mean this?\n    status\n'
  })
  expect(flag.err).toContain(
    "Unrecognized flag: --jso in command codevisor status\n\n  Did you mean this?\n    --json"
  )
  expect(lonely.err).toContain("Missing required argument: machine")
  expect(port).toMatchObject({ code: 1, err: "\nERROR\n  Missing value for flag --port\n" })
  expect(await codevisor(["--version"])).toEqual({ code: 0, out: "codevisor v3.2.1\n", err: "" })
})

test("reports a running server, as text and as JSON", async () => {
  const { port } = await answering({
    "GET /v1/info": {
      status: 200,
      body: {
        id: "local",
        name: "Studio",
        version: "3.2.1",
        machineId: "m-1",
        hostname: "studio.local",
        platform: "darwin",
        arch: "arm64"
      }
    },
    "GET /v1/harnesses": {
      status: 200,
      body: [
        { id: "codex", readiness: { state: "ready", version: "1.2", path: "/bin/codex" } },
        { id: "claude-code", readiness: { state: "unavailable", detail: "Not installed" } }
      ]
    }
  })

  const text = await codevisor(["status"], { env: { CODEVISOR_PORT: port } })
  const json = await codevisor(["status", `--port=${port}`, "--json"])

  expect(text.out).toBe(
    [
      `Codevisor server 3.2.1 is running on port ${port}`,
      "  name:      Studio",
      "  machine:   studio.local (m-1)",
      "  platform:  darwin/arm64",
      "  harnesses:",
      "    codex: ready 1.2 (/bin/codex)",
      "    claude-code: unavailable — Not installed",
      ""
    ].join("\n")
  )
  expect(JSON.parse(json.out)).toEqual({
    running: true,
    port: Number(port),
    name: "Studio",
    version: "3.2.1",
    serverId: "local",
    machineId: "m-1",
    platform: "darwin",
    arch: "arm64",
    hostname: "studio.local",
    harnesses: [
      { id: "codex", state: "ready", version: "1.2", path: "/bin/codex" },
      { id: "claude-code", state: "unavailable", detail: "Not installed" }
    ]
  })
})

test("says so when no server answers", async () => {
  const { port } = await answering({})
  const env = { CODEVISOR_PORT: port }

  expect(await codevisor(["status", "--json"], { env })).toEqual({
    code: 1,
    out: `{"running":false,"port":${port},"installedVersion":"3.2.1"}\n`,
    err: ""
  })
  expect(await codevisor(["flags", "enable", "web view"], { env })).toMatchObject({
    code: 1,
    err: "Couldn't turn web view on: Nothing here\n"
  })
  expect(await codevisor(["token"], { env })).toMatchObject({ code: 1 })
  expect(await codevisor(["logs"], { env })).toMatchObject({
    code: 1,
    err: expect.stringContaining("No log file at ")
  })
  expect((await codevisor(["machines", "list"], { env: { CODEVISOR_PORT: "9" } })).err).toBe(
    "Couldn't list machines: Codevisor server is not running on port 9; start it with: codevisor start\n"
  )
})

test("lists machines and flags, and adds a machine", async () => {
  const { asked, port } = await answering({
    "GET /v1/machines": {
      status: 200,
      body: {
        machines: [
          { id: "a", name: "Studio", isCurrent: true, online: true, os: "macOS" },
          { id: "b", name: "Box", isCurrent: false, online: false, addedBy: "Studio" }
        ]
      }
    },
    "POST /v1/machines/invite": {
      status: 201,
      body: { code: "cvi1.x.y", expiresAt: "2030-01-01T00:00:00Z" }
    },
    "POST /v1/machines/add": {
      status: 201,
      body: { machine: { id: "b", name: "Box", online: true, isCurrent: false } }
    },
    "GET /v1/feature-flags": {
      status: 200,
      body: {
        flags: [
          { id: "web", enabled: true, description: "Web things" },
          { id: "voice-chat", enabled: false, description: "Talk" }
        ]
      }
    }
  })
  const env = { CODEVISOR_PORT: port }

  expect((await codevisor(["machines", "list"], { env })).out).toBe(
    "Studio  (this machine)  macOS  a\nBox  offline  added by Studio  b\n"
  )
  expect((await codevisor(["machines", "invite"], { env })).out).toBe("cvi1.x.y\n")
  expect((await codevisor(["flags", "list"], { env })).out).toBe(
    "web         on   Web things\nvoice-chat  off  Talk\n"
  )
  expect(
    (await codevisor(["machines", "add", "me@box", "--ssh-port", "2222", "--desktop"], { env })).out
  ).toContain("✓ Box is on your account (online).\n  Its desktop wasn't set up.")
  expect(asked.find(({ route }) => route === "POST /v1/machines/add")?.body).toEqual({
    ssh: "me@box",
    sshPort: 2222,
    desktop: true
  })
})

test("starts, restarts and stops a server of its own", async () => {
  const home = homeWithTmp()
  const run = (...words: string[]) => codevisor(words, { home, env: { CODEVISOR_PORT: "" } })
  const portFile = () =>
    parsed<{
      port: number
    }>(readFileSync(join(home, ".codevisor/data/server-port.json"), "utf8"))
  onTestFinished(async () => void (await run("stop")))

  const free = await answering({})
  const started = await codevisor(["start", "--port", String(Number(free.port) + 1)], { home })
  const { port } = portFile()
  const again = await run("start")
  const token = await run("token")
  const logs = await run("logs")
  const pid = Number(readFileSync(join(home, ".codevisor/data/server.pid"), "utf8"))
  const restarted = await run("restart")
  const newPid = Number(readFileSync(join(home, ".codevisor/data/server.pid"), "utf8"))
  const stopped = await run("stop")

  expect(started).toMatchObject({
    code: 0,
    out: `Codevisor server is running on port ${port} (pid ${pid})\n`,
    err: ""
  })
  expect(again.out).toBe(`Codevisor server is already running on port ${port}\n`)
  expect(token.out.trim().length).toBeGreaterThan(20)
  expect(logs.out).toContain("listening at")
  expect(restarted).toMatchObject({
    code: 0,
    out: expect.stringContaining("Codevisor server stopped\nCodevisor server is running on port")
  })
  expect(newPid).not.toBe(pid)
  expect(stopped.out).toBe("Codevisor server stopped\n")
  expect((await run("stop")).out).toBe("Codevisor server is not running\n")
})

const joinable = async (answers: Parameters<typeof openCloud>[0] = {}) => {
  setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")
  const cloud = await openCloud(answers)
  const { services } = await makeServices("server-a")
  const server = await startWithApp(services)
  const env = { CODEVISOR_PORT: new URL(server.url).port, CODEVISOR_CLOUD_URL: `${cloud.url}/` }
  return { cloud, server, env }
}

test("logs in with a code approved on another device, then logs out", async () => {
  const { cloud, server, env } = await joinable()
  const polls = [
    { status: 400, value: { error: "authorization_pending" } },
    { status: 200, value: { access_token: SESSION_TOKEN } }
  ]
  cloud.answers.push(({ path }) => {
    if (path === "/.well-known/codevisor")
      return {
        value: {
          service: "codevisor-cloud",
          instance: "Stand-in",
          version: "1",
          protocols: [1],
          authProviders: []
        }
      }
    if (path === "/api/auth/device/code")
      return {
        value: {
          device_code: "d-1",
          user_code: "ABCD-EFGH",
          verification_uri: "/device",
          interval: 0.05,
          expires_in: 60
        }
      }
    if (path === "/api/auth/device/token") return polls.shift()
    return undefined
  })

  const login = await codevisor(["auth", "login", "--name", "Studio"], { env })
  const again = await codevisor(["auth", "login"], { env })
  const status = await codevisor(["auth", "status"], { env })
  const logout = await codevisor(["auth", "logout"], { env })
  const after = await codevisor(["auth", "status"], { env })

  expect(login).toMatchObject({ code: 0, err: "" })
  expect(login.out).toContain(`Logging this machine in to Stand-in (${cloud.url})`)
  expect(login.out).toContain(
    `Or log in from a browser:\n  ${cloud.url}/device?user_code=ABCD-EFGH\n  Code: ABCD-EFGH`
  )
  expect(login.out).toContain("✓ Connected as Studio.")
  expect(again.out).toContain(`This machine is already connected to ${cloud.url}.`)
  expect(status).toMatchObject({
    code: 0,
    out: expect.stringMatching(/^Connected to .*\n {2}device id: .*\n {2}relay: {5}connected\n$/)
  })
  expect(logout).toMatchObject({
    code: 0,
    out: expect.stringContaining(`Disconnected this machine from ${cloud.url}`)
  })
  expect(after).toMatchObject({
    code: 0,
    out: expect.stringContaining("This machine is not connected to a Codevisor Cloud account.")
  })
  expect((await jsonRequest(server, "/v1/cloud")).body).not.toHaveProperty("deviceId")
})

test("stops logging in when the code is denied", async () => {
  const { cloud, env } = await joinable()
  cloud.answers.push(({ path }) => {
    if (path === "/.well-known/codevisor")
      return {
        value: {
          service: "codevisor-cloud",
          instance: "Stand-in",
          version: "1",
          protocols: [1],
          authProviders: []
        }
      }
    if (path === "/api/auth/device/code")
      return {
        value: {
          device_code: "d-1",
          user_code: "ABCD",
          verification_uri: "/device",
          interval: 0.05
        }
      }
    if (path === "/api/auth/device/token") return { status: 400, value: { error: "access_denied" } }
    return undefined
  })

  expect(await codevisor(["auth", "login"], { env })).toMatchObject({
    code: 1,
    err: "The request was denied.\n"
  })
  expect(
    await codevisor(["auth", "login", "--invite", "-"], { env, input: "nonsense\n" })
  ).toMatchObject({
    code: 1,
    err: "That isn't a Codevisor machine invite. Create one with: codevisor machines invite\n"
  })
})

const openTools = (port: string, words: ReadonlyArray<string> = []) => {
  const child = open(["mcp", ...words], homeWithTmp(), { CODEVISOR_PORT: port })
  const heard: Array<JsonFields> = []
  createInterface({ input: child.stdout! }).on("line", (line) => void heard.push(JSON.parse(line)))
  const exit = new Promise<number | null>((done) => child.once("exit", done))
  onTestFinished(() => void child.kill("SIGKILL"))
  const send = (message: object) =>
    void child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
  const ask = async (id: number, method: string, params: object = {}) => {
    send({ id, method, params })
    return vi.waitFor(() => {
      const answer = heard.find((message) => message["id"] === id)
      if (answer === undefined) throw new Error(`No answer to ${method}`)
      return answer
    }, PATIENCE)
  }
  const greet = () =>
    ask(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "Grok", version: "1" }
    })
  return { ask, greet, send, heard, exit, close: () => child.stdin?.end() }
}

test("serves this machine's tools over stdio", async () => {
  const machine = await startMachine()
  const tools = openTools(new URL(machine.server.url).port)

  const greeting = await tools.greet()
  tools.send({ method: "notifications/initialized" })
  const listed = await tools.ask(2, "tools/list")
  const ran = await tools.ask(3, "tools/call", {
    name: "execute",
    arguments: { description: "Add", code: "async () => 20 + 22" }
  })
  const wrong = await tools.ask(4, "resources/list")
  tools.close()

  expect(greeting["result"]).toEqual({
    protocolVersion: "2025-06-18",
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: "codevisor", version: "3.2.1" }
  })
  expect(listed["result"].tools.map(({ name }: { name: string }) => name)).toContain("execute")
  expect(ran["result"].isError).not.toBe(true)
  expect(JSON.stringify(ran["result"])).toContain("42")
  expect(wrong["error"]).toEqual({ code: -32601, message: "Method not found" })
  expect(await tools.exit).toBe(0)
})

test("answers a tool call with why Codevisor couldn't be reached", async () => {
  const refusing = await answering({
    "POST /v1/mcp-gateways": {
      status: 404,
      body: { error: "No project named gadget. Projects: Widget" }
    }
  })
  const call = { name: "execute", arguments: { description: "Where am I", code: "async () => 1" } }
  const away = openTools("9")
  const refused = openTools(refusing.port, ["--project", "gadget"])

  await Promise.all([away.greet(), refused.greet()])

  expect((await away.ask(2, "tools/call", call))["result"]).toEqual({
    isError: true,
    content: [
      {
        type: "text",
        text: "Codevisor isn't running on this machine (nothing answered on port 9). Open the Codevisor app or run codevisor start, then try again."
      }
    ]
  })
  expect((await refused.ask(2, "tools/call", call))["result"].content[0].text).toBe(
    "Codevisor couldn't open a connection: No project named gadget. Projects: Widget"
  )
  expect(refusing.asked[0]?.body).toEqual({ clientName: "Grok", project: "gadget" })
})
