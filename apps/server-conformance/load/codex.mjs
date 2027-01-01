import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"

if (process.argv.includes("--version")) {
  console.log("codex-cli 99.1.0")
  process.exit(0)
}

if (process.argv.includes("login")) process.exit(0)

const SECONDS = Number(process.env.LOAD_SECONDS ?? 60)
const WORDS = "the server reads a file and then runs tests while it writes the next answer ".repeat(
  40
)
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const model = {
  model: "gpt-a",
  displayName: "GPT A",
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [{ reasoningEffort: "medium" }]
}

const answers = {
  initialize: () => ({ userAgent: "load" }),
  "account/read": () => ({
    account: { type: "chatgpt", email: "sample@example.com", planType: "plus" },
    requiresOpenaiAuth: true
  }),
  "model/list": () => ({ data: [model] }),
  "skills/list": () => ({ data: [] }),
  "config/read": () => ({ config: {} }),
  "thread/start": () => ({ thread: { id: randomUUID() }, model: "gpt-a" }),
  "thread/resume": ({ threadId }) => ({ thread: { id: threadId }, model: "gpt-a" }),
  "thread/read": ({ threadId }) => ({ thread: { id: threadId, name: null } })
}

const work = async (threadId, turnId) => {
  const tell = (method, params) => send({ method, params: { threadId, turnId, ...params } })
  tell("turn/started", { turn: { id: turnId } })
  const until = Date.now() + SECONDS * 1_000
  let used = 0
  for (let step = 0; Date.now() < until; step += 1) {
    await write(tell, `${turnId}-said-${step}`)
    await command(tell, `${turnId}-ran-${step}`, step)
    used += 900
    tell("thread/tokenUsage/updated", {
      tokenUsage: {
        total: { totalTokens: used, inputTokens: used, outputTokens: 100, cachedInputTokens: 0 },
        last: { totalTokens: 900, inputTokens: 800, outputTokens: 100, cachedInputTokens: 0 },
        modelContextWindow: 200_000
      }
    })
  }
  tell("turn/completed", { turn: { id: turnId, status: "completed" } })
}

const write = async (tell, itemId) => {
  tell("item/started", { item: { type: "agentMessage", id: itemId, phase: "commentary" } })
  let text = ""
  for (let part = 0; part < 40; part += 1) {
    const delta = WORDS.slice(part * 20, part * 20 + 20)
    text += delta
    tell("item/agentMessage/delta", { itemId, delta })
    await pause(25)
  }
  tell("item/completed", { item: { type: "agentMessage", id: itemId, phase: "commentary", text } })
}

const command = async (tell, id, step) => {
  const item = { type: "commandExecution", id, command: `run check ${step}`, processId: "7" }
  tell("item/started", { item })
  let output = ""
  for (let part = 0; part < 10; part += 1) {
    const delta = `${part} ${WORDS.slice(0, step % 7 === 0 ? 4_000 : 400)}\n`
    output += delta
    tell("item/commandExecution/outputDelta", { itemId: id, delta })
    await pause(40)
  }
  tell("item/completed", {
    item: { ...item, status: "completed", exitCode: 0, aggregatedOutput: output }
  })
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params = {} } = JSON.parse(line)
  if (method === undefined || id === undefined) return
  if (method !== "turn/start") {
    send({ id, result: answers[method]?.(params) ?? {} })
    return
  }
  const turnId = randomUUID()
  send({ id, result: { turn: { id: turnId } } })
  void work(params.threadId, turnId)
})
