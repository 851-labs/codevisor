import { validId } from "./records.mjs"

const voiceAgent = "5ca11ed0-0000-4000-8000-000000000001"
const batchLimit = 32
const handoff = '<codevisor-event type="bot.handoff">'
const closing = "</codevisor-event>"
const nestedEvent = /<\s*\/?\s*codevisor-event/i

export function otherParty(id, ownerId) {
  return validId(id) && id.toLowerCase() !== ownerId.toLowerCase()
}

export function promptAfterHandoff(text) {
  if (!text.startsWith(handoff)) return text
  const end = text.indexOf(closing, handoff.length)
  if (end < 0 || nestedEvent.test(text.slice(handoff.length, end))) return undefined
  const start = end + closing.length
  if (!text.startsWith("\n\n", start)) return undefined
  return text.slice(start + 2)
}

export function eventRow(owner, text, visible) {
  const summaries = []
  const block = /<codevisor-event ([^<>]{1,4096})>(.*?)<\/codevisor-event>\s*/sy
  const source = text.trim()
  let count = 0
  while (block.lastIndex < source.length) {
    const match = block.exec(source)
    if (!match || ++count > batchLimit || nestedEvent.test(match[2])) return undefined
    const header = eventHeader(match[1])
    if (!header) return undefined
    const summary = eventSummary(owner, header, visible)
    if (summary === undefined) return undefined
    if (summary !== null) summaries.push(summary)
  }
  if (!summaries.length) return undefined
  return { kind: "event", text: summaries.join("\n") }
}

const events = new Map([
  ["bot.created", "Bot created"],
  ["bot.projects_changed", "Bot projects changed"],
  ["session.restarted", "Codevisor restarted"],
  ["session.usage_limit_reset", "Usage limit reset"],
  ["question.answered", "Answer delivered"],
  ["session.turn_ended", "Agent finished"],
  ["session.waiting_for_user", "Agent is waiting for input"],
  ["session.errored", "Agent hit an error"],
  ["execution.job_finished", "Job finished"],
  ["exec.task_finished", "Background task finished"],
  ["harness.task_finished", "Background task finished"],
  ["plugin.event", "Plugin event"]
])

function eventHeader(header) {
  const attribute = /([a-zA-Z]+)="([^"<>]*)"(?:\s+|$)/y
  const fields = Object.create(null)
  while (attribute.lastIndex < header.length) {
    const match = attribute.exec(header)
    if (!match || Object.hasOwn(fields, match[1])) return undefined
    fields[match[1]] = match[2]
  }
  return fields
}

const threadFields = new Set([
  "type",
  "from",
  "to",
  "threadId",
  "botId",
  "agentId",
  "machineId",
  "name"
])
const agentEvents = new Set([
  "session.user_message",
  "session.turn_ended",
  "session.errored",
  "session.waiting_for_user",
  "execution.job_finished",
  "exec.task_finished"
])
const taskEvents = new Set(["exec.task_finished", "harness.task_finished"])

function eventSummary(owner, fields, visible) {
  if (fields.type === "thread.message") return threadSummary(owner, fields)
  if (fields.from != null || fields.to != null || fields.botId != null || fields.threadId != null)
    return undefined
  if (fields.type === "bot.created" && Object.keys(fields).length !== 1) return undefined
  if (agentEvents.has(fields.type) && !validId(fields.agentId)) return undefined
  if (fields.agentId != null && !validId(fields.agentId)) return undefined
  if (!visible({ ...fields })) return undefined
  if (fields.machineId != null && !validId(fields.machineId)) return undefined
  if (fields.type === "session.user_message") return null
  if (fields.type === "session.turn_ended" && fields.stopKind === "usageLimit")
    return "Agent paused at its usage limit"
  if (fields.type === "session.waiting_for_user" && fields.kind === "planApproval")
    return "Agent proposed a plan"
  if (fields.type === "execution.job_finished" && fields.state === "failed") return "Job failed"
  if (taskEvents.has(fields.type) && (fields.status === "failed" || fields.state === "failed"))
    return "Background task failed"
  return events.get(fields.type)
}

function threadSummary(owner, fields) {
  if (!Object.keys(fields).every((key) => threadFields.has(key))) return undefined
  const { from, to, botId, agentId, threadId, machineId } = fields
  if (!validId(threadId) || !validId(machineId) || (from == null) === (to == null)) return undefined
  const party = from ?? to
  if (party === "bot" && agentId == null && otherParty(botId, owner.id))
    return from ? "Bot sent a message" : "Sent a message to a bot"
  if (party === "agent" && botId == null && otherParty(agentId, owner.session)) {
    if (agentId.toLowerCase() === voiceAgent) return "1 voice message"
    return from ? "Agent sent a message" : "Sent a message to an agent"
  }
  return undefined
}
