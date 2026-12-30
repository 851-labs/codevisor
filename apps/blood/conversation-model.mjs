import { fieldChoices, fieldRole, parameterText, record, selectable } from "./capability-fields.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { availableParameters, selectFields } from "./model-catalog.mjs"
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

export function chatOptions(page) {
  const { session, stateUpdates } = page
  if (!Array.isArray(stateUpdates) || !sessionOptions(page).model) return undefined
  const update = stateUpdates.findLast((row) => row?.sessionUpdate === "config_option_update")
  if (!update || !validConfigUpdate(update, session)) return undefined
  const fields = update.configOptions
  const result = { parameters: [] }
  for (const field of selectFields(fields)) {
    if (field.role !== "model" && field.role !== "effort") continue
    const raw = fields.find((row) => row?.id === field.id)
    const selected = publicField(session, raw, field)
    if (!selected) continue
    if (field.role === "model") result.model = selected
    else {
      if (
        selected.options.length > 1 &&
        selected.options.some((choice) => choice.id === "persistent")
      )
        selected.persistent = true
      result.parameters.push(selected)
    }
  }
  for (const field of availableParameters(fields)) {
    const raw = fields.find((row) => row?.id === field.field)
    if (raw.category !== "model_config" && raw.category !== "speed" && raw.id !== "speed") continue
    const selected = publicField(session, raw, field)
    if (selected) result.parameters.push(selected)
  }
  if (!result.model && !result.parameters.length) return undefined
  if (Buffer.byteLength(JSON.stringify(result)) > 64 * 1024) return undefined
  return result
}

function publicField(session, field, { current, options, speed = false }) {
  if (!publicSource(field) || !configLabel(field.id) || !configLabel(field.name)) return undefined
  if (session.unavailableConfigSelections?.[field.id]) return undefined
  const raw = fieldChoices(field, fieldRole(field))
  const offered = options.filter((option) => publicChoice(field, raw?.get(option.id)))
  if (!offered.some((option) => option.id === current)) return undefined
  return {
    field: field.id,
    name: field.name,
    current,
    options: offered,
    ...(speed ? { speed: true } : {})
  }
}

function publicChoice(field, choice) {
  if (!publicSource(choice) || !configLabel(choice.value) || !configLabel(choice.name)) return false
  const group = field.options.find(
    (entry) => Array.isArray(entry?.options) && entry.options.includes(choice)
  )
  return !group || publicSource(group)
}

export function offeredConfigChoice({ model, parameters }, id, value) {
  const field = model?.field === id ? model : parameters.find((option) => option.field === id)
  return field && field.current !== value && field.options.some((option) => option.id === value)
}

export function confirmsSelection(update, session, id, value) {
  if (!validConfigUpdate(update, session) || session.unavailableConfigSelections?.[id]) return false
  const [field, duplicate] = update.configOptions.filter((option) => option?.id === id)
  if (duplicate || !publicSource(field) || !selectable(field) || field.currentValue !== value)
    return false
  return publicChoice(field, fieldChoices(field, fieldRole(field))?.get(value))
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
