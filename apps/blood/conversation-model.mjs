import { fieldChoices, fieldRole, parameterText, record, selectable } from "./capability-fields.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { plainText } from "./question-fields.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { validId } from "./records.mjs"

export function sessionOptions(page) {
  const { session, stateUpdates = [] } = page
  const { origin, harnessId: harness, ...chat } = session
  const result = { harness: "", model: "", effort: "" }
  if (!publicSource(page) || !publicSource(chat) || chat.latestBotMessage != null) return result
  if (origin != null && !["codevisor", "imported", "herdman"].includes(origin)) return result
  if (!validId(harness) || !configLabel(harness)) return result
  result.harness = harness
  if (!Array.isArray(stateUpdates)) return result

  const latest = stateUpdates.findLast((row) => row?.sessionUpdate === "config_option_update")
  if (latest && !validConfigUpdate(latest, session)) return result
  const fields = latest?.configOptions ?? []
  if (!fields.length) return { ...result, ...savedOptions(session) }
  const selected = (role) => selectedLabel(fields, role, session.unavailableConfigSelections)
  return { harness, model: selected("model"), effort: selected("effort") }
}

function validConfigUpdate(row, session) {
  if (!publicSource(row) || !Array.isArray(row.configOptions)) return false
  if (row.sessionId !== undefined && row.sessionId !== session.id) return false
  const keys = ["serverId", "harnessId", "harnessAccountId", "agentSessionId"]
  return keys.every((key) => row[key] === undefined || row[key] === session[key])
}

function selectedLabel(fields, role, unavailable) {
  const [field, duplicate] = fields.filter((item) => record(item) && fieldRole(item) === role)
  if (duplicate || !publicSource(field) || !selectable({ id: role, ...field })) return ""
  if (field.id && fields.some((item) => item !== field && item?.id === field.id)) return ""
  const category = role === "model" ? "model" : "thought_level"
  if (field.category != null && field.category !== category) return ""
  if (unavailable != null && !record(unavailable)) return ""
  if (unavailable?.[field.id ?? role]) return ""
  if (role === "model" && unavailable?.model) return ""
  if (!parameterText(field.currentValue) || hasHiddenTag(field.currentValue)) return ""

  const choice = fieldChoices(field, role)?.get(field.currentValue)
  if (!publicSource(choice)) return ""
  const group = field.options.find((entry) => entry.options?.includes(choice))
  if (group && !publicSource(group)) return ""
  return configLabel(choice.name)
}

function configLabel(value) {
  if (!parameterText(value)) return ""
  const text = value.replace(/\[1m\]$/i, "").replace(/^([\w-]+)\/(?=[a-z0-9][\w.-]*$)/i, "$1 ")
  return plainText(text, 256) ? value : ""
}

const extraEfforts = new Map([
  ["claude-code", ["max"]],
  ["pi", ["off", "minimal", "max"]],
  ["opencode", ["default", "minimal", "max"]]
])

export function savedOptions(session) {
  const { harnessId, configSelections: saved, unavailableConfigSelections: missing = {} } = session
  if (!publicSource(saved) || !record(missing)) return {}
  const model = configLabel(saved.model)
  if (model === "default" || missing.model) return {}
  if (!/^(?:[\w-]+\/)?[a-z0-9][\w.-]*(?:\[1m\])?$/i.test(model)) return {}

  const ids = ["effort", "thought_level", "reasoning_effort", "reasoning"]
  const id = ids.find((key) => Object.hasOwn(saved, key))
  if (!id || missing[id]) return { model }
  const level = saved[id]
  const extra = extraEfforts.get(harnessId) ?? ["minimal", "persistent"]
  if (!["low", "medium", "high", "xhigh", ...extra].includes(level)) return { model }
  const effort = level === "xhigh" ? "X-High" : level[0].toUpperCase() + level.slice(1)
  return { model, effort }
}
