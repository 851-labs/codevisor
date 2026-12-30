import { timestamp, validId } from "./records.mjs"

export function userFork(session) {
  const { forkedFromAgentId: parent, forkedFromAgentMachineId: machine } = session
  return (
    validId(parent) &&
    validId(session.id) &&
    parent.toLowerCase() !== session.id.toLowerCase() &&
    machine === session.serverId &&
    validId(machine) &&
    session.createdBy === "user"
  )
}

export function forkMarker(item) {
  const { origin, ...row } = item
  return (
    origin === "fork" &&
    row.role === "user" &&
    row.hasDetails === false &&
    row.isGenerating === false &&
    row.createdAt === row.updatedAt &&
    timestamp(row.createdAt) &&
    typeof row.text === "string" &&
    row.text.startsWith("Forked from ") &&
    completeResource(row) &&
    row.initiatedBy == null &&
    row.messageId == null &&
    row.phase == null &&
    row.turnId == null &&
    row.stopReason == null &&
    row.stopKind == null &&
    row.retryable == null &&
    row.attachments == null &&
    row.interactions == null &&
    row.setupRequests == null &&
    row.pluginSetups == null &&
    row.planDocument == null &&
    publicSource(row, "user")
  )
}

export function completedCompaction(item) {
  if (item?.compaction !== "completed" || item.role !== "assistant" || item.text !== "")
    return false
  const { compaction: _compaction, ...fields } = item
  return (
    fields.isGenerating === false &&
    fields.stopReason === "end_turn" &&
    fields.stopKind == null &&
    fields.stopDetail == null &&
    !fields.retryable &&
    fields.phase == null &&
    fields.messageId == null &&
    fields.textResource == null &&
    fields.planResource == null &&
    fields.planDocument == null &&
    fields.attachments == null &&
    fields.interactions == null &&
    fields.setupRequests == null &&
    fields.pluginSetups == null &&
    fields.apps == null &&
    timestamp(fields.endedAt) &&
    timestamp(fields.createdAt) &&
    Date.parse(fields.endedAt) >= Date.parse(fields.createdAt) &&
    publicSource(fields, "assistant")
  )
}

function completeSnapshot(value) {
  if (value.isSnapshot !== undefined && value.isSnapshot !== true) return false
  return !value.partial && !value.truncated
}

export function publicSource(value, role) {
  if (!publicFields(value, role)) return false
  for (const meta of [value.meta, value._meta, value.metadata]) {
    if (meta != null && !publicFields(meta, role)) return false
  }
  return true
}

function publicFields(value, role) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  if (!completeSnapshot(value) || value.isBot) return false
  if (value.visible !== undefined && value.visible !== true) return false
  if (value.isVisible !== undefined && value.isVisible !== true) return false
  if (value.hidden || value.isHidden || value.private || value.isPrivate) return false
  if (value.visibility != null && value.visibility !== "public") return false
  if (value.channel != null && value.channel !== "final") return false
  if (value.phase != null && !["commentary", "final"].includes(value.phase)) return false
  if (value.role != null && value.role !== role) return false
  if (value.speaker != null && value.speaker !== role) return false
  if (value.sender != null && value.sender !== role) return false
  if (value.audience !== undefined && !userAudience(value.audience)) return false
  if (value.annotations !== undefined && !publicAnnotations(value.annotations)) return false
  return (
    value.origin == null &&
    value.sentByAgentId == null &&
    value.sentByAgentMachineId == null &&
    value.attribution == null &&
    value.compaction == null &&
    value.parentToolCallId == null &&
    value.codevisorSubagent == null &&
    value.detailResource == null &&
    value.botId == null
  )
}

function publicAnnotations(value) {
  if (!userAudience(value?.audience)) return false
  return Object.keys(value).every((key) => ["audience", "priority", "lastModified"].includes(key))
}

function userAudience(audience) {
  return (
    Array.isArray(audience) &&
    audience.includes("user") &&
    audience.every((role) => role === "user" || role === "assistant")
  )
}

export function completeResource(item) {
  return item.textResource == null || textField(item)?.sizeBytes === item.text.length * 2
}

export function textField(item) {
  const resource = item.textResource
  if (resource == null) return undefined
  if (!publicSource(resource, item.role) || !isTextKey(resource.entryKey, item.messageId))
    return undefined
  if (typeof item.id !== "string" || !item.id || resource.itemId !== item.id) return undefined
  if (!Array.isArray(resource.fields) || resource.fields.length !== 1) return undefined

  const [field] = resource.fields
  if (
    publicSource(field, item.role) &&
    field.name === "text" &&
    field.encoding === "text" &&
    (item.textRevision == null || field.revision === item.textRevision) &&
    (item.textGeneration == null || field.generation === item.textGeneration)
  )
    return field
  return undefined
}

function isTextKey(key, messageId) {
  if (typeof key !== "string" || !/^(?:message::.+|imported-text|text:\d+)$/.test(key)) return false
  if (messageId == null || !key.startsWith("message::")) return true
  return typeof messageId === "string" && key === "message::" + messageId
}
