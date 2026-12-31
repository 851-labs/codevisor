import * as fs from "node:fs"
import { createInterface } from "node:readline"

import {
  dieIfTold,
  log,
  noteHeard,
  playerOf,
  roundOf,
  script,
  scriptedAnswer,
  write
} from "./stand-in.mjs"

const args = process.argv.slice(2)

if (args.includes("--version")) {
  if (script.versionFails === true) process.exit(3)
  console.log(script.version ?? "2.1.358 (Claude Code)")
  process.exit(0)
}

const launchEnv = [
  "HIDDEN",
  "MINE",
  "DEBUG",
  "NODE_OPTIONS",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_RESUME_INTERRUPTED_TURN",
  "CLAUDE_CODE_RESUME_PROMPT",
  "CLAUDE_CODE_RESUME_REASON"
]

const mcpFlag = args.indexOf("--mcp-config")
const mcpText = (value) => (value.startsWith("{") ? value : fs.readFileSync(value, "utf8"))

const describeStart = () => {
  const env = Object.fromEntries(launchEnv.map((name) => [name, process.env[name] ?? null]))
  if (mcpFlag === -1) {
    log({ started: args, folder: process.cwd(), env })
    return
  }
  const mcp = JSON.parse(mcpText(args[mcpFlag + 1]))
  log({ started: args.with(mcpFlag + 1, "<mcp>"), folder: process.cwd(), env, mcp })
}

describeStart()
dieIfTold()

const valueOf = (flag) => args.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1)
const following = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
const sessionId =
  following("--session-id") ??
  valueOf("--session-id") ??
  following("--resume") ??
  valueOf("--resume")

const models = [
  { value: "default", displayName: "Default", description: "" },
  {
    value: "opus",
    resolvedModel: "claude-opus-5",
    displayName: "Opus",
    description: "Opus 5 · Most capable",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high", "max"],
    supportsFastMode: true
  },
  {
    value: "sonnet",
    displayName: "Sonnet",
    description: "Sonnet 5 · Everyday",
    supportsEffort: true,
    supportedEffortLevels: ["low", "high"]
  },
  { value: "haiku", displayName: "Haiku", description: "Fast" }
]

const usual = {
  initialize: { commands: [], agents: [], models, account: {} },
  cancel_async_message: { cancelled: true }
}

const say = (message) => write({ uuid: "message", session_id: sessionId, ...message })

const play = playerOf({
  say: ({ say: message }) => say(message),
  ask: ({ ask, id }) => write({ type: "control_request", request_id: id ?? "ask-1", request: ask }),
  drop: ({ drop }) => write({ type: "control_cancel_request", request_id: drop }),
  file: ({ file, text }) => fs.appendFileSync(file, text)
})

const reply = (id, subtype, scripted) => {
  if (scripted?.silent === true) return
  if (scripted !== undefined && "error" in scripted) {
    write({
      type: "control_response",
      response: { subtype: "error", request_id: id, error: scripted.error }
    })
    return
  }
  write({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: id,
      response: scripted?.response ?? usual[subtype]
    }
  })
}

const answer = async ({ request_id: id, request }) => {
  log({ method: request.subtype, request })
  noteHeard(request.subtype)
  const scripted = scriptedAnswer(request.subtype)
  await play(scripted?.before)
  reply(id, request.subtype, scripted)
  await play(scripted?.after)
}

const textOf = ({ message }) => {
  if (typeof message.content === "string") return message.content
  return message.content.find((block) => block.type === "text")?.text ?? ""
}

const takeMessage = async (message) => {
  log({ method: "user", ...message })
  noteHeard("user")
  const text = textOf(message)
  noteHeard(text)
  await play(roundOf(text, script.turns?.[text] ?? script.turns?.[""] ?? []))
}

const handle = (message) => {
  if (message.type === "control_request") return answer(message)
  if (message.type === "user") return takeMessage(message)
  log({ method: message.type, message })
  return noteHeard("answer")
}

createInterface({ input: process.stdin })
  .on("line", (line) => void handle(JSON.parse(line)))
  .on("close", () => {
    if (script.outlivesInput !== true) process.exit(0)
  })
