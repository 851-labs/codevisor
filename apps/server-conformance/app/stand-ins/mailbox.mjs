import { createInterface } from "node:readline"

const ACCOUNT = "dev.codevisor/account"
const SUBSCRIPTION = "io.modelcontextprotocol/subscriptionId"
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const PENDING = Symbol("pending")

const tool = (name, description) => ({
  name,
  description,
  inputSchema: { type: "object", properties: {} }
})

const tools = [
  tool("whoami", "Say which account is used"),
  tool("deliver", "Put a message into the mailbox"),
  tool("diary", "Say which calls arrived")
]

const events = [
  { name: "mail.polled", title: "Polled mail", delivery: ["poll"] },
  { name: "mail.arrived", title: "New mail", delivery: ["push"] },
  { name: "mail.hooked", title: "Hooked mail", delivery: ["webhook"] }
].map((event) => ({
  description: "Mail in the stand-in mailbox",
  inputSchema: { type: "object", properties: {} },
  payloadSchema: {
    type: "object",
    properties: { subject: { type: "string" }, size: { type: "integer" } }
  },
  ...event
}))

const extensions = {
  "io.modelcontextprotocol/events": {},
  "dev.codevisor/webhooks": { ingress: [{ name: "alerts", title: "Alerts" }] }
}

const mail = []
const diary = []
const streams = new Map()

const occurrence = ({ name, eventId, subject, size }, index) => ({
  eventId,
  name,
  timestamp: "2026-10-27T09:00:00.000Z",
  data: { subject, size },
  cursor: String(index + 1)
})

const deliver = (message) => {
  mail.push({ eventId: `mail-${mail.length + 1}`, size: 1, ...message })
  for (const [id, name] of streams) {
    if (name === message.name) sayTo(id, "event", occurrence(mail.at(-1), mail.length - 1))
  }
  return {}
}

const sayTo = (id, kind, params) =>
  say({
    method: `notifications/events/${kind}`,
    params: { ...params, _meta: { [SUBSCRIPTION]: id } }
  })

const structured = (value) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value
})

const toolAnswers = {
  whoami: (params) => ({ account: params._meta?.[ACCOUNT] ?? null }),
  deliver: ({ arguments: message }) => deliver(message),
  diary: () => ({ calls: diary })
}

const answers = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion,
    capabilities: { tools: {}, extensions },
    serverInfo: { name: "mailbox", version: "1.0.0" }
  }),
  "tools/list": () => ({ tools }),
  "tools/call": (params) => structured(toolAnswers[params.name](params)),
  "events/list": () => ({ events }),
  "events/poll": ({ name, cursor, maxEvents }) => {
    const seen = cursor === null ? mail.length : Number(cursor)
    const fresh = mail.slice(seen, seen + maxEvents)
    return {
      events: fresh
        .map((message, index) => occurrence(message, seen + index))
        .filter((one) => one.name === name),
      cursor: String(seen + fresh.length),
      hasMore: seen + fresh.length < mail.length,
      nextPollMs: 1
    }
  },
  "events/stream": ({ name }, id) => {
    streams.set(id, name)
    sayTo(id, "active", { cursor: String(mail.length) })
    return PENDING
  },
  "events/subscribe": () => ({ cursor: "hook-0", refreshBefore: "2099-01-01T00:00:00.000Z" }),
  "events/unsubscribe": () => ({}),
  "codevisor/webhook": () => ({}),
  "codevisor/account/remove": () => ({}),
  "codevisor/account/check": (params) => {
    const { fields, accessToken } = params._meta[ACCOUNT]
    if (fields.token === "wrong")
      throw refusal(INVALID_PARAMS, "That token isn't valid", { field: "token" })
    if (fields.token === "odd") throw refusal(-32000, "The mailbox is closed")
    if (accessToken !== undefined) return { routeKeys: [`box:${accessToken}`, ""] }
    return { identity: `${fields.name}@mailbox.example`, label: "Mail" }
  }
}

const refusal = (code, message, data) => Object.assign(new Error(message), { code, data })

const answerTo = ({ id, method, params }) => {
  const answer = answers[method]
  if (answer === undefined) throw refusal(METHOD_NOT_FOUND, "Method not found")
  if (/^(events|codevisor)\//.test(method)) diary.push({ method, params: params ?? {} })
  return answer(params ?? {}, id)
}

const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line)
  if (message.method === "notifications/cancelled") streams.delete(message.params.requestId)
  if (message.id === undefined) return
  try {
    const result = answerTo(message)
    if (result !== PENDING) say({ id: message.id, result })
  } catch ({ code, message: text, data }) {
    say({ id: message.id, error: { code, message: text, ...(data === undefined ? {} : { data }) } })
  }
})
