import { appendFileSync } from "node:fs"
import { createServer } from "node:http"

import {
  describeStart,
  dieIfTold,
  noteHeard,
  playerOf,
  roundOf,
  script,
  scriptedAnswer
} from "./stand-in.mjs"

const quietly = (entry) => appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify(entry)}\n`)

if (process.argv.includes("--version")) {
  console.log(script.version ?? "opencode 2.99.0")
  process.exit(0)
}

describeStart(["HIDDEN", "MINE", "OPENCODE_CONFIG_CONTENT"])
dieIfTold()

const root = "ses_1"
const expected = `Basic ${Buffer.from(`opencode:${process.env.OPENCODE_PASSWORD}`).toString("base64")}`

const model = (providerID, id, name, more = {}) => ({ providerID, id, name, ...more })
const usualModels = [
  model("openai", "gpt-6", "GPT-6", {
    variants: [{ id: "low" }, { id: "x-high" }],
    limit: { context: 272000 }
  }),
  model("anthropic", "opus", "Opus", { variants: [{ id: "default" }, { id: "max" }] }),
  model("anthropic", "haiku", "Haiku"),
  model("anthropic", "retired", "Retired", { enabled: false })
]
const usualAgents = [
  { id: "build", name: "Build", description: "Writes code" },
  { id: "plan", description: "" },
  { id: "title", hidden: true },
  { id: "general", mode: "subagent" }
]

const project = process.env.FAKE_AGENT_FOLDER ?? process.cwd()

const usual = {
  "GET /api/info": () => ({ version: "2.99.0" }),
  "GET /api/plugin": () => ({ data: [{ id: "builtin" }] }),
  "GET /api/model": () => ({ data: script.models ?? usualModels }),
  "GET /api/model/default": () => ({ data: { providerID: "openai", id: "gpt-6" } }),
  "GET /api/agent": () => ({ data: script.agents ?? usualAgents }),
  "GET /api/command": () => ({ data: script.commands ?? [{ name: "review" }] }),
  "GET /api/skill": () => ({ data: script.skills ?? [] }),
  "POST /api/session": () => ({ data: { id: root, ...script.session } }),
  [`GET /api/session/${root}`]: () => ({
    data: { id: root, cost: 0.25, location: { directory: project }, ...script.session }
  })
}

const listeners = new Set()
const inputs = []
const steers = []

const placed = (value) =>
  JSON.parse(
    JSON.stringify(value)
      .replaceAll("$here", JSON.stringify(project).slice(1, -1))
      .replaceAll("$input", inputs.at(-1) ?? "none")
  )

const send = (message) => {
  for (const listener of listeners) listener.write(`data: ${JSON.stringify(message)}\n\n`)
}

const delivery = (id) => ({
  type: "session.inbox.delivered",
  data: { sessionID: root, inboxID: id }
})

const play = playerOf({
  event: ({ event, session = root, data }) =>
    send(placed({ type: event, data: { sessionID: session, ...data } })),
  deliver: ({ deliver }) =>
    send(delivery(deliver === "steer" ? (steers.shift() ?? "none") : inputs.at(-1))),
  stream: ({ stream }) => {
    for (const listener of listeners) listener.write(stream)
  },
  hangUp: () => {
    for (const listener of listeners) listener.end()
  }
})

const turnFor = (path, body) => {
  if (path.endsWith("/compact")) return script.turns?.["/compact"] ?? []
  const text = path.endsWith("/command") ? `/${body.name}` : body.text
  return roundOf(text, script.turns?.[text] ?? script.turns?.[""] ?? [])
}

const accept = (path, body) => {
  if (!/\/(prompt|command|compact)$/.test(path)) return []
  if (body.resume === false) {
    steers.push(body.id)
    return script.steers?.[body.text] ?? []
  }
  if (steers.includes(body.id)) {
    noteHeard("wake")
    return script.wakes?.[body.text] ?? []
  }
  inputs.push(body.id)
  return turnFor(path, body)
}

const answerWith = (response, scripted, key) => {
  if (scripted?.silent === true) return
  const body = scripted?.body ?? usual[key]?.() ?? {}
  const text = typeof body === "string" ? body : JSON.stringify(placed(body))
  response.writeHead(scripted?.status ?? 200, { "content-type": "application/json" })
  response.end(text)
}

const answer = async (request, body, response) => {
  const address = new URL(request.url, "http://localhost")
  const key = `${request.method} ${address.pathname}`
  const scripted = scriptedAnswer(key)
  quietly({
    method: key,
    query: Object.fromEntries(address.searchParams),
    allowed: request.headers.authorization === expected,
    ...(body === undefined ? {} : { body })
  })
  const moves = request.method === "POST" && scripted?.status === undefined
  const turn = moves ? accept(address.pathname, body ?? {}) : []
  await play(scripted?.before)
  if (moves && body?.resume === false) response.once("finish", () => noteHeard("steer"))
  answerWith(response, scripted, key)
  noteHeard(address.pathname.split("/").at(-1))
  await play(turn)
  await play(scripted?.after)
}

const listen = (response) => {
  const scripted = script.events
  if (scripted !== undefined) {
    response.writeHead(scripted.status ?? 200, { "content-type": "text/event-stream" })
    response.end(scripted.body ?? "")
    return
  }
  response.writeHead(200, { "content-type": "text/event-stream" })
  listeners.add(response)
  response.on("close", () => listeners.delete(response))
  response.write(`data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`)
}

const server = createServer((request, response) => {
  if (request.url === "/api/event") {
    listen(response)
    return
  }
  const chunks = []
  request.on("data", (chunk) => chunks.push(chunk))
  request.on("end", () => {
    const text = Buffer.concat(chunks).toString("utf8")
    void answer(request, text === "" ? undefined : JSON.parse(text), response)
  })
})

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address()
  console.log(script.greeting ?? JSON.stringify({ url: `http://127.0.0.1:${port}/` }))
})
process.stdin.on("end", () => process.exit(0)).resume()
