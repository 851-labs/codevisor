import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"

const [home, minutes, report, ...command] = process.argv.slice(2)
if (command.length === 0) {
  console.error("Use: node watch-server.mjs <home folder> <minutes> <report.json> <server> [words]")
  process.exit(1)
}

const PORT = 48_918
const address = `http://127.0.0.1:${PORT}`
const PROBE_EVERY_MS = 20
const CHATS_BY_LENGTH =
  "select session_id as id, count(*) as items from chat_items group by session_id order by items"
const data = join(resolve(home), ".codevisor/data")
const chats = longestAndShortest()
const started = performance.now()
const since = () => Math.round(performance.now() - started)
const result = { command: command.join(" "), opening: {}, probes: {}, memory: [] }

const child = spawn(
  command[0],
  [...command.slice(1), "serve", "--port", String(PORT), "--direct-path", "disabled"],
  {
    env: {
      HOME: resolve(home),
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      LANG: "C.UTF-8",
      SHELL: "/bin/sh",
      CODEVISOR_SENTRY_DSN: "",
      CODEVISOR_POSTHOG_HOST: "",
      CODEVISOR_CLOUD_URL: "http://127.0.0.1:1",
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => name.startsWith("CODEVISOR_BLOOD_"))
      )
    },
    stdio: ["ignore", "inherit", "inherit"]
  }
)
const life = { isOver: false }
const ended = new Promise((done) => child.once("exit", done)).then(() => (life.isOver = true))

while (!life.isOver) {
  const answer = await fetch(`${address}/v1/health`).catch(() => undefined)
  if (answer !== undefined) result.firstAnswerMs ??= since()
  if (answer?.ok && (await answer.json()).ok) break
  await sleep(5)
}
result.readyMs = since()
const probes = [
  probe("health", "/v1/health"),
  probe("chat", `/v1/sessions/${chats.shortest}/transcript`)
]
const memory = watchMemory()
for (const [name, path] of Object.entries({
  navigation: "/v1/navigation",
  workspaces: "/v1/workspace-snapshot",
  projects: "/v1/projects",
  sessions: "/v1/sessions",
  bots: "/v1/bots",
  feed: "/v1/feed",
  longChat: `/v1/sessions/${chats.longest}/transcript`,
  longChatState: `/v1/sessions/${chats.longest}`,
  search: `/v1/sessions/${chats.longest}/transcript/search?q=zebra`
})) {
  result.opening[name] = await timed(path)
  console.log(name, JSON.stringify(result.opening[name]))
}
const until = started + Number(minutes) * 60_000
while (!life.isOver && performance.now() < until) await sleep(1_000)
child.kill("SIGTERM")
const stopping = performance.now()
await ended
result.stopMs = Math.round(performance.now() - stopping)
clearInterval(memory)
await Promise.all(probes)
writeFileSync(report, `${JSON.stringify(result, null, 2)}\n`)
console.log(
  JSON.stringify({ ...result, memory: [result.memory[0], result.memory.at(-1)] }, null, 2)
)

async function timed(path) {
  const from = performance.now()
  const answer = await fetch(`${address}${path}`).catch((error) => ({ status: String(error) }))
  const bytes = (await answer.arrayBuffer?.())?.byteLength
  return { status: answer.status, ms: Math.round(performance.now() - from), bytes }
}

async function probe(name, path) {
  const waits = []
  const slow = []
  while (!life.isOver) {
    const at = since()
    const { status, ms } = await timed(path)
    if (life.isOver) break
    waits.push(ms)
    if (ms > 50 || status !== 200) slow.push({ at, ms, status })
    await sleep(PROBE_EVERY_MS)
  }
  waits.sort((a, b) => a - b)
  result.probes[name] = {
    count: waits.length,
    median: waits[waits.length >> 1],
    p99: waits[Math.floor(waits.length * 0.99)],
    longest: waits.at(-1),
    slow: slow.slice(0, 200)
  }
}

function watchMemory() {
  lookAtMemory()
  return setInterval(lookAtMemory, 10_000)
}

function lookAtMemory() {
  const status = `/proc/${child.pid}/status`
  if (!existsSync(status)) return
  const read = readFileSync(status, "utf8")
  const megabytes = (field) =>
    Math.round(Number(read.match(new RegExp(`${field}:\\s+(\\d+)`))?.[1] ?? 0) / 1024)
  result.memory.push({ at: since(), now: megabytes("VmRSS"), highest: megabytes("VmHWM") })
}

function longestAndShortest() {
  const db = new DatabaseSync(join(data, "codevisor-server.sqlite"), { readOnly: true })
  const rows = db.prepare(CHATS_BY_LENGTH).all()
  db.close()
  return { shortest: String(rows[0].id), longest: String(rows.at(-1).id) }
}
