import { createInterface } from "node:readline"

import { whileWaiting } from "./playing.mjs"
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
    "GEMINI_CLI_TRUST_WORKSPACE",
    "KILO_PERMISSION",
    "AUTOHAND_PERMISSION_MODE",
    "GROK_CONFIG",
    "GROK_SUBAGENTS",
    "GROK_WORKFLOWS"
  ],
  ["--admin-policy"]
)
dieIfTold()

const send = (message) => write({ jsonrpc: "2.0", ...message })
const replies = new Map()
let nextAsk = 100

const inSession = (params) =>
  JSON.parse(
    JSON.stringify(params ?? {}).replaceAll("$here", JSON.stringify(process.cwd()).slice(1, -1))
  )

const play = playerOf({
  update: ({ update, session = "session-1", meta }) =>
    send({
      method: "session/update",
      params: inSession({
        sessionId: session,
        update,
        ...(meta === undefined ? {} : { _meta: meta })
      })
    }),
  notify: ({ notify, params }) => send({ method: notify, params: inSession(params) }),
  ask: async ({ ask, params, detached }) => {
    const id = nextAsk++
    const answered = new Promise((resolve) => replies.set(id, resolve))
    send({ id, method: ask, params: inSession(params) })
    if (!detached) await whileWaiting(() => answered)
  }
})

const usual = {
  initialize: () => ({
    protocolVersion: 1,
    agentCapabilities: {},
    authMethods: [],
    ...script.hello
  }),
  "session/new": () => ({ sessionId: "session-1", ...script.session }),
  "session/load": () => script.session ?? {}
}

const textOf = (params) => (params.prompt ?? []).find((block) => block.type === "text")?.text ?? ""

const turnFor = (text) => roundOf(text, script.turns?.[text] ?? script.turns?.[""] ?? [])

const answerPrompt = async (id, params) => {
  const moves = turnFor(textOf(params))
  await play(moves)
  const last = moves.at(-1) ?? {}
  if (last.fail !== undefined) send({ id, error: last.fail })
  else send({ id, result: { stopReason: last.stop ?? "end_turn", ...last.result } })
  await play(last.after)
}

const answer = async (id, method, params) => {
  if (method === "session/prompt") {
    await answerPrompt(id, params)
    return
  }

  const scripted = scriptedAnswer(method)
  await play(scripted?.before)
  if (scripted?.silent === true) return
  if (scripted?.error !== undefined) send({ id, error: scripted.error })
  else send({ id, result: inSession(scripted?.result ?? usual[method]?.(params) ?? {}) })
  await play(scripted?.after)
}

const handle = ({ id, method, params = {}, result, error }) => {
  log({ id: method === undefined ? id : undefined, method, params, result, error })
  if (method === undefined) {
    replies.get(id)?.()
    return
  }
  if (id === undefined) noteHeard(method)
  else void answer(id, method, params)
}

createInterface({ input: process.stdin }).on("line", (line) => handle(JSON.parse(line)))
