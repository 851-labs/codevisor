import { createInterface } from "node:readline"

import {
  answerProbe,
  describeStart,
  dieIfTold,
  log,
  noteHeard,
  playerOf,
  roundOf,
  script,
  scriptedAnswer,
  write
} from "./stand-in.mjs"

answerProbe()
describeStart(
  [
    "HIDDEN",
    "MINE",
    "CODEVISOR_MCP_GATEWAY_NAME",
    "CODEVISOR_MCP_GATEWAY_URL",
    "CODEVISOR_MCP_GATEWAY_TOKEN"
  ],
  ["-e"]
)
dieIfTold()

const model = { id: "gpt-6", name: "GPT-6", provider: "openai-codex", contextWindow: 272000 }
const usual = {
  get_state: { sessionId: "pi-1", model, thinkingLevel: "medium" },
  get_available_models: { models: [model] },
  get_available_thinking_levels: { levels: ["low", "medium", "high"] },
  get_commands: { commands: [] },
  prompt: { disposition: "started" },
  compact: { summary: "Earlier work" },
  set_model: { id: "sonnet", name: "Sonnet", provider: "anthropic", contextWindow: 200000 }
}

const play = playerOf({ event: ({ event }) => write(event) })

const turnFor = ({ message, streamingBehavior }) => {
  const turns = streamingBehavior === undefined ? script.turns : script.steers
  return roundOf(message, turns?.[message] ?? turns?.[""] ?? [])
}

const reply = (id, type, scripted) => {
  if (scripted?.silent === true) return
  if (scripted !== undefined && "error" in scripted) {
    write({ type: "response", id, command: type, success: false, error: scripted.error })
    return
  }
  write({
    type: "response",
    id,
    command: type,
    success: true,
    data: scripted?.data ?? usual[type] ?? null
  })
}

const startsTurn = (scripted) =>
  !("error" in (scripted ?? {})) && scripted?.data?.disposition !== "handled"

const answer = async (request) => {
  const { id, type } = request
  const scripted = scriptedAnswer(type)
  await play(scripted?.before)
  reply(id, type, scripted)
  if (type === "prompt" && startsTurn(scripted)) await play(turnFor(request))
  await play(scripted?.after)
}

const handle = (request) => {
  log(request)
  noteHeard(request.type)
  if (request.type !== "extension_ui_response") void answer(request)
}

createInterface({ input: process.stdin }).on("line", (line) => handle(JSON.parse(line)))
