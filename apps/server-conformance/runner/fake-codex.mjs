import { randomUUID } from "node:crypto"
import * as fs from "node:fs"
import { createInterface } from "node:readline"

import { whilePlaying, whileWaiting } from "./playing.mjs"

const script = JSON.parse(fs.readFileSync(process.env.FAKE_AGENT_SCRIPT, "utf8"))
const log = (entry) => fs.appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify(entry)}\n`)

if (process.argv.includes("--version")) {
  console.log("codex-cli 99.1.0")
  process.exit(0)
}

const watched = ["CODEX_HOME", "OPENAI_API_KEY", "CODEVISOR_MCP_GATEWAY_TOKEN", "HIDDEN"]
log({
  started: process.argv.slice(2),
  folder: process.cwd(),
  env: Object.fromEntries(watched.map((name) => [name, process.env[name] ?? null]))
})

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const TITLE_THREAD = "title-thread"
const replies = new Map()
let nextAsk = 100
const suffix = script.uniqueIds ? `-${randomUUID()}` : ""
const firstThread = `thread-1${suffix}`
let turns = 0
let thread = firstThread

const fill = (value, turn) =>
  JSON.parse(JSON.stringify(value).replaceAll("$turn", turn).replaceAll("$thread", thread))

const steps = {
  notify: ({ notify, params }, turn) => send({ method: notify, params: fill(params, turn) }),
  ask: async ({ ask, params, detached }, turn) => {
    const id = nextAsk++
    const answered = new Promise((resolve) => replies.set(id, resolve))
    send({ id, method: ask, params: fill(params, turn) })
    if (!detached) await whileWaiting(() => answered)
  },
  wait: ({ wait }) => pause(wait),
  raw: ({ raw }) => process.stdout.write(raw),
  stderr: ({ stderr }) => fs.writeSync(2, stderr),
  exit: async ({ exit }) => {
    await pause(50)
    process.exit(exit)
  }
}

const turnName = () => `turn-${turns}${suffix}`

const playAll = async (moves, turn) => {
  for (const move of moves) {
    const kind = Object.keys(steps).find((name) => name in move)
    await steps[kind](move, turn)
  }
}

const play = async (moves = [], turn) => {
  if (moves.length > 0) await whilePlaying(() => playAll(moves, turn))
}

const threads = { "thread/start": firstThread, "thread/fork": `thread-forked${suffix}` }
const nameOf = (params) => (params.input ?? []).find((item) => item.type === "text")?.text ?? ""

const started = (method, params) => {
  if (params.ephemeral) return { thread: { id: TITLE_THREAD } }
  return { thread: { id: params.threadId ?? threads[method] }, model: script.model ?? "gpt-a" }
}

const usual = {
  initialize: () => ({ userAgent: "fake" }),
  "thread/start": (params) => started("thread/start", params),
  "thread/fork": () => ({ thread: { id: threads["thread/fork"] }, model: "gpt-a" }),
  "thread/resume": (params) => started("thread/resume", params),
  "model/list": () => ({ data: script.models }),
  "skills/list": () => ({ data: [{ cwd: process.cwd(), skills: script.skills ?? [] }] }),
  "config/read": () => ({ config: { mcp_servers: { mine: {} } } }),
  "thread/read": () => ({ thread: { id: firstThread, name: script.threadName ?? null } })
}

const turnStarted = {
  notify: "turn/started",
  params: { threadId: "$thread", turn: { id: "$turn" } }
}

const startTurn = async (id, params) => {
  const isTitle = params.threadId === TITLE_THREAD
  if (!isTitle) {
    turns += 1
    thread = params.threadId
  }
  const turn = isTitle ? "title-turn" : turnName()
  const text = nameOf(params)
  const failure = script.turnFailures?.[text]
  if (failure !== undefined) {
    send({ id, error: failure })
    return
  }

  send({ id, result: { turn: { id: turn } } })
  if (isTitle) {
    await play(script.title, turn)
    return
  }
  await play([turnStarted, ...(script.turns[text] ?? script.turns[""] ?? [])], turn)
}

const answer = async (id, method, params) => {
  if (method === "turn/start") {
    await startTurn(id, params)
    return
  }

  const scripted = script.responses?.[method]
  if (scripted?.error !== undefined) send({ id, error: scripted.error })
  else send({ id, result: scripted?.result ?? usual[method]?.(params) ?? {} })
  const isAboutTitle = method === "turn/interrupt" && params.threadId === TITLE_THREAD
  if (!isAboutTitle) await play(scripted?.after, turnName())
}

const handle = ({ id, method, params = {}, result, error }) => {
  log({ id: method === undefined ? id : undefined, method, params, result, error })
  if (method === undefined) replies.get(id)?.()
  else if (id !== undefined) void answer(id, method, params)
}

createInterface({ input: process.stdin }).on("line", (line) => handle(JSON.parse(line)))
