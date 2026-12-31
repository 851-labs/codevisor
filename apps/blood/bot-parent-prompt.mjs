import { isDeepStrictEqual } from "node:util"

import { agentDetail } from "./bot-agent-scope.mjs"
import { safeText } from "./bot-log-rows.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { queueText } from "./conversation.mjs"
import { unrestricted } from "./provisional-answer.mjs"
import { validId } from "./records.mjs"
import { verifiedParentPrompt } from "./running-turn.mjs"
import { workspaceAgentDetail } from "./workspace-agent.mjs"

export function parentPrompts(route, page) {
  if (!route.botAgent && !route.workspaceAgent) return undefined
  return (index) => {
    const fields = parentFields(route, page, index)
    if (!fields) return undefined
    const text = queueText(fields)
    if (!text?.trim() || !safeText(text)) return undefined
    const line = { user: false, notice: true, author: "Parent agent", text }
    return { item: page.items[index], line, quotes: [] }
  }
}

export function parentVisibility(route, page, index) {
  const item = page.items[index]
  if (
    (!route.botAgent && !route.workspaceAgent) ||
    item.role !== "user" ||
    item.sentByAgentId == null
  )
    return undefined
  return parentFields(route, page, index) !== undefined
}

function parentFields(route, page, index) {
  const agent = route.botAgent ?? route.workspaceAgent
  const item = page.items[index]
  if (item.role !== "user" || item.isGenerating !== false) return undefined
  const fields = verifiedParentPrompt(item, agent)
  if (!fields || !visiblePrompt(item)) return undefined
  const current = route.botAgent ? agentDetail : workspaceAgentDetail
  if (agent.owner.state !== "active" || !current(route, page.session)) return undefined
  if (!publicSource(page) || !unrestricted(page) || !unrestricted(page.session)) return undefined
  if (!matchingMirror(page, index, agent)) return undefined
  return fields
}

function visiblePrompt(item) {
  if (!validId(item.id) || !unrestricted(item)) return false
  const resource = item.textResource
  return resource == null || (unrestricted(resource) && unrestricted(resource.fields?.[0]))
}

const mirrored = ["id", "role", "messageId", "text", "createdAt", "isGenerating", "attachments"]

function matchingMirror({ items, conversation }, index, agent) {
  const item = items[index]
  const id = item.id.toLowerCase()
  const duplicate = (row, i) => i !== index && validId(row?.id) && row.id.toLowerCase() === id
  if (items.some(duplicate)) return false
  if (conversation === undefined) return true
  if (!Array.isArray(conversation) || conversation.length !== items.length) return false
  if (conversation.some(duplicate)) return false

  const copy = conversation[index]
  if (!copy || !mirrored.every((key) => isDeepStrictEqual(copy[key], item[key]))) return false
  if (!Object.keys(copy).every((key) => isDeepStrictEqual(copy[key], item[key]))) return false
  if (copy.sentByAgentId === undefined && copy.sentByAgentMachineId === undefined) return true
  return verifiedParentPrompt(copy, agent) !== undefined
}
