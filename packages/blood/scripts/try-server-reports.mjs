import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { hostname, tmpdir, userInfo } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { parseArgs } from "node:util"

import { fakeAgentEnvironment } from "./fake-agent.mjs"

const { values } = parseArgs({ options: { app: { type: "string" }, server: { type: "string" }, runner: { type: "string" }, keep: { type: "string" } } })
const root = resolve(import.meta.dirname, "../../..")
const programs = values.app === undefined ? ownPrograms() : packagedPrograms(resolve(values.app))
const PATIENCE_MS = 30_000
const PRODUCT = "codevisor"
const PERSON = "Maren Lindqvist"
const PROJECT = "Merger with Norrland Bank"
const SAID = "Tell nobody that we sell in March"
const PRIVATE = [PERSON, "Maren", "Lindqvist", PROJECT, "Norrland", SAID, "March", "sk-ant-made-up", "0123456789abcdef", "hunter2", "marens-laptop", "192.168.7.42", "fe80::1c2d", "maren.l@norrland.example", "plan for the board"]

const work = mkdtempSync(join(tmpdir(), "server-reports-"))
const home = join(work, PERSON)
const folder = join(home, PROJECT)
const FIELDS = new Set(["event_id", "timestamp", "platform", "level", "release", "environment", "tags", "sdk", "user", "fingerprint", "exception", "dist"])
const TAGS = new Set(["runtime", "language", "server_version", "os", "os_version", "arch", "feature_flags", "component", "update_channel", "stop_kind", "harness_id", "origin", "route", "held_up", "cause", "sqlite_code"])
const ERRORS = {
  paths: `stream error: could not read ${folder}/plan for the board.docx, retrying '${folder}/notes.md'`,
  words: `invalid_request_error: messages.3.content: "${SAID}" can't be processed for ${PERSON} in project ${PROJECT}`,
  secrets: `request failed: Authorization: Bearer sk-ant-made-up-0123456789abcdef, password=hunter2, account maren.l@norrland.example`,
  hosts: `connect ECONNREFUSED 192.168.7.42:8443 (marens-laptop.local), then fe80::1c2d, https://marens-laptop.local/${encodeURIComponent(PROJECT)}?user=Maren`
}

const receiver = await listen()
const server = await begin()
try {
  await share(server.url)
  const chat = await openChat(server.url)
  for (const [name, said] of Object.entries(ERRORS)) {
    const before = receiver.asked.length
    await post(`${server.url}/v1/sessions/${chat}/prompt`, { text: said, messageId: randomUUID() })
    await until(`the error about ${name} arrives`, () => receiver.asked.length > before)
  }
  if (values.keep !== undefined) for (const [at, one] of receiver.asked.entries()) writeFileSync(`${values.keep}-${at + 1}.http`, one.raw)
  for (const one of receiver.asked) console.log(JSON.stringify(JSON.parse(one.body.split("\n")[2]).exception))
  for (const one of receiver.asked) {
    const event = JSON.parse(one.body.split("\n")[2])
    assert.deepEqual(Object.keys(event).filter((name) => !FIELDS.has(name)), [])
    assert.deepEqual(Object.keys(event.tags).filter((name) => !TAGS.has(name) && !name.startsWith("flag_")), [])
    assert.equal(event.sdk.settings.infer_ip, "never")
    assert.deepEqual(event.user, { geo: { region: "not recorded" } })
  }
  const names = [hostname(), userInfo().username].filter((name) => name !== PRODUCT)
  const told = [...PRIVATE, ...names].filter((secret) => receiver.asked.some(({ raw }) => raw.toString("utf8").includes(secret)))
  assert.deepEqual(told, [], "The server's reports tell something private")
  console.log("The server's reports say what failed, and nothing about who it was")
} finally {
  server.process.kill("SIGTERM")
  await server.ended
  receiver.close()
  rmSync(work, { recursive: true, force: true, maxRetries: 5 })
}

async function begin() {
  const agent = fakeAgentEnvironment(work)
  const script = JSON.parse(readFileSync(agent.FAKE_AGENT_SCRIPT, "utf8"))
  script.turnFailures = Object.fromEntries(Object.values(ERRORS).map((message) => [message, { code: -32_000, message }]))
  writeFileSync(agent.FAKE_AGENT_SCRIPT, JSON.stringify(script))
  const data = join(home, ".codevisor/data")
  mkdirSync(data, { recursive: true })
  mkdirSync(folder, { recursive: true })
  const env = {
    ...agent,
    HOME: home,
    CODEVISOR_BLOOD_RUNNER: programs.runner,
    CODEVISOR_PLUGINS_FOLDER: programs.plugins,
    CODEVISOR_TERMINAL_RESOURCES: programs.terminal,
    CODEVISOR_DATA_DIR: data,
    CODEVISOR_LOGS_DIR: join(home, ".codevisor/logs"),
    CODEVISOR_VERSION: "1.2.3",
    CODEVISOR_ENABLE_DIAGNOSTICS: "1",
    CODEVISOR_SENTRY_DSN: `http://trial@127.0.0.1:${receiver.port}/1`
  }
  const words = [programs.entry, "serve", "--host", "127.0.0.1", "--preferred-port", String(await freePort()), "--db", join(data, "codevisor-server.sqlite"), "--auth", "token", "--kind", "local", "--name", `${PERSON}'s computer`]
  const child = spawn(programs.server, words, { cwd: home, env, stdio: ["ignore", "pipe", "inherit"] })
  const ended = new Promise((done) => child.once("exit", done))
  let said = ""
  child.stdout.on("data", (part) => (said += part))
  await until("the server listens", () => child.exitCode !== null || /listening at (\S+)/.test(said))
  return { process: child, ended, url: /listening at (\S+)/.exec(said)[1] }
}

function ownPrograms() {
  const built = join(root, "tmp/blood-server/bin")
  return {
    server: resolve(values.server ?? join(built, "codevisor-server-dev")),
    runner: resolve(values.runner ?? join(built, "codevisor-runner-dev")),
    entry: join(root, "apps/server/dist/main.js"),
    plugins: join(root, "plugins"),
    terminal: join(root, "packages/terminal/resources")
  }
}

function packagedPrograms(app) {
  return {
    server: join(app, "bin/codevisor-server"),
    runner: join(app, "libexec/codevisor-runner"),
    entry: join(app, "main.js"),
    plugins: join(app, "plugins"),
    terminal: join(app, "terminal")
  }
}

async function share(url) {
  const entries = [{ key: "shareCrashReports", value: true, timestamp: { wallMs: 1, counter: 0, deviceId: "trial" } }]
  await ask(`${url}/v1/sync/settings`, { method: "PUT", body: JSON.stringify({ entries }) })
}

async function openChat(url) {
  const accounts = `${url}/v1/harnesses/codex/accounts`
  let known = []
  await until("the made-up agent is found", async () => {
    known = await ask(accounts)
    return known.length > 0
  })
  await post(`${accounts}/${known[0].id}/auth/probe`, {})
  const project = await post(`${url}/v1/projects`, { folderPath: folder, name: PROJECT })
  const workspace = { id: randomUUID(), projectId: project.id, name: PROJECT, hasCustomName: true, rootDirectory: folder }
  const made = await post(`${url}/v1/workspaces`, { workspace, session: { projectId: project.id, harnessId: "codex", title: SAID } })
  return made.session.id
}

function post(url, body) {
  return ask(url, { method: "POST", body: JSON.stringify(body) })
}

async function ask(url, request = {}) {
  const answer = await fetch(url, { ...request, headers: { "content-type": "application/json" } })
  const text = await answer.text()
  if (!answer.ok) throw new Error(`${url}: ${answer.status} ${text}`)
  return text === "" ? undefined : JSON.parse(text)
}

function freePort() {
  return new Promise((ready) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => ready(port))
    })
  })
}

function listen() {
  const asked = []
  const receiving = createServer((socket) => {
    let raw = Buffer.alloc(0)
    socket.on("error", () => socket.destroy())
    socket.on("data", (part) => {
      raw = Buffer.concat([raw, part])
      const end = raw.indexOf("\r\n\r\n")
      const length = Number(/content-length: (\d+)/i.exec(raw.subarray(0, Math.max(end, 0)).toString("latin1"))?.[1] ?? 0)
      if (end < 0 || raw.length < end + 4 + length) return
      asked.push({ raw, body: raw.subarray(end + 4).toString("utf8") })
      raw = Buffer.alloc(0)
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
    })
  })
  return new Promise((ready) => receiving.listen(0, "127.0.0.1", () => ready({ asked, port: receiving.address().port, close: () => receiving.close() })))
}

async function until(what, holds) {
  for (const end = Date.now() + PATIENCE_MS; Date.now() < end; await wait(50)) if (await holds()) return
  throw new Error(`Waited too long until ${what}`)
}
