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
describeStart(["HIDDEN", "MINE"])
dieIfTold()

const session = "muse-1"
const send = (message) => write({ jsonrpc: "2.0", ...message })
const replies = new Map()
let nextAsk = 1
let command = "none"

const placed = (value) =>
  JSON.parse(
    JSON.stringify(value ?? {})
      .replaceAll("$here", JSON.stringify(process.cwd()).slice(1, -1))
      .replaceAll("$command", command)
  )

const about = (params) => placed({ sessionId: session, ...params })

const play = playerOf({
  notify: ({ notify, params }) => send({ method: notify, params: about(params) }),
  ask: async ({ ask, params, detached }) => {
    const id = `ask-${nextAsk++}`
    const answered = new Promise((resolve) => replies.set(id, resolve))
    send({ id, method: ask, params: about(params) })
    if (!detached) await whileWaiting(() => answered)
  }
})

const models = [
  {
    modelId: "spark",
    displayLabel: "Muse Spark",
    providerId: "meta",
    profileId: "p1",
    isActive: true,
    variants: ["low", "medium", "high"]
  },
  {
    modelId: "glow",
    displayLabel: "Muse Glow",
    providerId: "meta",
    profileId: null,
    defaultReasoningEffort: "ultra",
    reasoningEffortVariants: [{ tier: "none" }, { tier: "ultra" }, {}]
  },
  { modelId: "ember", isDefault: true },
  { displayLabel: "Nobody" }
]

const usual = {
  initialize: () => ({
    serverInfo: { version: "1.5.0" },
    schema: {
      fingerprint: "sha256:6de32db08bbbe0deb478d2bfcaba001e9fb490986bc80db3aceb4d996abf7df9"
    },
    ...script.hello
  }),
  "session/start": () => ({ session: { sessionId: session, ...script.session } }),
  "session/resume": () => ({ session: { sessionId: session, ...script.session } }),
  "model/list": () => ({ models: script.models ?? models }),
  "skill/list": () => ({ skills: script.skills ?? [] }),
  "turn/start": () => ({ turnId: command }),
  "turn/steer": ({ expectedTurnId }) => ({ turnId: expectedTurnId }),
  "account/read": () => ({ state: "accountLogin", label: "me@example.com" })
}

const textOf = ({ input }) => {
  const [first] = input ?? []
  if (first?.type === "skill") return `/${first.selector}`
  return first?.text ?? ""
}

const turnFor = (params) => {
  const text = textOf(params)
  return roundOf(text, script.turns?.[text] ?? script.turns?.[""] ?? [])
}

const answer = async (id, method, params) => {
  if (method === "turn/start") command = params.commandId
  const scripted = scriptedAnswer(method) ?? scriptedAnswer(`${method} ${params.sessionId}`)
  await play(scripted?.before)
  if (scripted?.silent === true) return
  if (scripted?.error !== undefined) send({ id, error: scripted.error })
  else send({ id, result: placed(scripted?.result ?? usual[method]?.(params) ?? {}) })
  if (method === "turn/start" && scripted?.error === undefined) await play(turnFor(params))
  await play(scripted?.after)
}

const handle = ({ id, method, params = {}, result, error }) => {
  if (!(script.unlogged ?? []).includes(method))
    log({ id: method === undefined ? id : undefined, method, params, result, error })
  if (method === undefined) {
    replies.get(id)?.()
    return
  }
  noteHeard(method)
  noteHeard(`${method} ${params.sessionId}`)
  if (id !== undefined) void answer(id, method, params)
}

createInterface({ input: process.stdin }).on("line", (line) => handle(JSON.parse(line)))
