import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs } from "node:util"

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    chats: { type: "string", default: "30" },
    apps: { type: "string", default: "3" },
    seconds: { type: "string", default: "60" },
    home: { type: "string" },
    report: { type: "string" }
  }
})
if (positionals.length === 0) {
  console.error(
    "Use: node load.mjs [--chats 30] [--apps 3] [--seconds 60] [--home <folder>] <server>"
  )
  process.exit(1)
}

const LONGEST_MS = 50
const PROBE_EVERY_MS = 10
const GIT = "/usr/bin/git"
const PORT = 48_919
const address = `http://127.0.0.1:${PORT}`
const seconds = Number(options.seconds)
const home = resolve(options.home ?? mkdtempSync(join(tmpdir(), "load-")))
const counts = { events: 0, eventBytes: 0, terminalBytes: 0 }
const sockets = []
const log = []

const server = start()
const life = { isOver: false }
const ended = new Promise((done) => server.once("exit", done)).then(() => (life.isOver = true))
try {
  await answering()
  const before = await get("/v1/health")
  await signIn()
  const chats = await openChats()
  for (let app = 0; app < Number(options.apps); app += 1) connectApp(chats)
  await Promise.all(chats.map(({ id, folder }) => openTerminal(id, folder)))
  const probes = ["/v1/health", "/v1/navigation", `/v1/sessions/${chats[0].id}/transcript`]
  const waits = Promise.all(probes.map(probe))
  const reading = Promise.all(chats.map(({ id }) => read(id)))
  const from = processorTime()
  await Promise.all(chats.map(({ id }) => post(`/v1/sessions/${id}/prompt`, { text: "Work" })))
  await sleep(seconds * 1_000)
  const spent = processorTime() - from
  life.isOver = true
  await reading
  report({ before, waits: await waits, spent })
} finally {
  for (const socket of sockets) socket.close()
  server.kill("SIGTERM")
  await ended
  if (options.home === undefined) rmSync(home, { recursive: true, force: true })
}

function start() {
  const bin = join(home, "bin")
  mkdirSync(bin, { recursive: true })
  const agent = new URL("codex.mjs", import.meta.url).pathname
  const script = (name, text) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 })
  script("codex", `exec "${process.execPath}" "${agent}" "$@"`)
  script("shell", "exec /usr/bin/env")
  const own = Object.entries(process.env).filter(([name]) => name.startsWith("CODEVISOR_BLOOD_"))
  const child = spawn(
    positionals[0],
    ["serve", "--port", String(PORT), "--direct-path", "disabled"],
    {
      env: {
        HOME: home,
        PATH: [bin, "/usr/bin", "/bin"].join(delimiter),
        SHELL: join(bin, "shell"),
        LANG: "C.UTF-8",
        LOAD_SECONDS: String(seconds + 5),
        CODEVISOR_SENTRY_DSN: "",
        CODEVISOR_POSTHOG_HOST: "",
        CODEVISOR_CLOUD_URL: "http://127.0.0.1:1",
        ...Object.fromEntries(own)
      },
      stdio: ["ignore", "pipe", "pipe"]
    }
  )
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (data) => log.push(String(data)))
  return child
}

async function answering() {
  while (!life.isOver) {
    const answer = await fetch(`${address}/v1/health`).catch(() => undefined)
    if (answer?.ok && (await answer.json()).ok) return
    await sleep(50)
  }
  throw new Error(`The server ended: ${log.join("")}`)
}

async function signIn() {
  const path = "/v1/harnesses/codex/accounts"
  const { id } = await post(path, {})
  await post(`${path}/${id}/login`, { methodId: "apiKey", apiKey: "sk-load" })
}

async function openChats() {
  const folder = join(home, "project")
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "README.md"), "# Sample\n")
  const git = (...words) =>
    execFileSync(GIT, [
      "-C",
      folder,
      "-c",
      "user.name=Sample",
      "-c",
      "user.email=s@example.com",
      ...words
    ])
  git("init", "-q")
  git("add", "-A")
  git("commit", "-q", "--allow-empty", "-m", "Start")
  const project = await post("/v1/projects", { folderPath: folder })
  const chats = []
  for (let at = 0; at < Number(options.chats); at += 1) {
    const { id } = await post("/v1/sessions", {
      projectId: project.id,
      harnessId: "codex",
      title: `Chat ${at}`
    })
    chats.push({ id, folder })
  }
  return chats
}

function connectApp(chats) {
  for (const path of [
    "/v1/events/socket",
    ...chats.map(({ id }) => `/v1/sessions/${id}/events/socket`)
  ]) {
    const socket = new WebSocket(`${address.replace("http", "ws")}${path}`)
    socket.addEventListener("message", ({ data }) => {
      counts.events += 1
      counts.eventBytes += data.length
    })
    sockets.push(socket)
  }
}

async function openTerminal(sessionId, cwd) {
  const clientId = `load-${sessionId}`
  const terminal = await post("/v1/terminals", {
    sessionId,
    cwd,
    cols: 120,
    rows: 40,
    shell: "/bin/sh"
  })
  const socket = new WebSocket(`${address.replace("http", "ws")}${terminal.websocketPath}`)
  socket.addEventListener("message", ({ data }) => (counts.terminalBytes += data.length))
  sockets.push(socket)
  await new Promise((open) => socket.addEventListener("open", open))
  const data = "while :; do seq 1 60; sleep 0.2; done\n"
  socket.send(JSON.stringify({ type: "input", clientId, clientSeq: 1, data }))
}

async function read(id) {
  while (!life.isOver) {
    await get(`/v1/sessions/${id}/transcript`)
    await sleep(2_000)
  }
}

async function probe(path) {
  const waits = []
  while (!life.isOver) {
    const from = performance.now()
    await get(path)
    waits.push(performance.now() - from)
    await sleep(PROBE_EVERY_MS)
  }
  waits.sort((a, b) => a - b)
  const at = (part) =>
    Math.round(waits[Math.min(waits.length - 1, Math.floor(waits.length * part))])
  const over = waits.filter((wait) => wait > LONGEST_MS).length
  return {
    path: path.replace(/[0-9a-f-]{36}/, "…"),
    count: waits.length,
    median: at(0.5),
    p99: at(0.99),
    longest: at(1),
    over
  }
}

function processorTime() {
  const fields = readFileSync(`/proc/${server.pid}/stat`, "utf8").split(") ")[1].split(" ")
  return (Number(fields[11]) + Number(fields[12])) / 100
}

function report({ waits, spent }) {
  const memory = Number(
    readFileSync(`/proc/${server.pid}/status`, "utf8").match(/VmHWM:\s+(\d+)/)[1]
  )
  const result = {
    server: positionals[0],
    chats: Number(options.chats),
    apps: Number(options.apps),
    seconds,
    waits,
    eventsPerSecond: Math.round(counts.events / seconds),
    eventMegabytes: Math.round(counts.eventBytes / 1e6),
    terminalMegabytes: Math.round(counts.terminalBytes / 1e6),
    processors: Number((spent / seconds).toFixed(2)),
    memoryMegabytes: Math.round(memory / 1024)
  }
  console.table(waits)
  console.log(JSON.stringify({ ...result, waits: undefined }))
  console.log(
    log
      .join("")
      .split("\n")
      .filter((line) => /slow|held|took/i.test(line))
      .slice(0, 40)
      .join("\n")
  )
  if (options.report) writeFileSync(options.report, `${JSON.stringify(result, null, 2)}\n`)
}

async function get(path) {
  const answer = await fetch(`${address}${path}`)
  const text = await answer.text()
  if (!answer.ok)
    throw new Error(`GET ${path} answered ${answer.status}: ${text}\n${log.slice(-20).join("")}`)
  return JSON.parse(text)
}

async function post(path, body) {
  const answer = await fetch(`${address}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  })
  const text = await answer.text()
  if (!answer.ok)
    throw new Error(`POST ${path} answered ${answer.status}: ${text}\n${log.slice(-20).join("")}`)
  return text === "" ? undefined : JSON.parse(text)
}
