import { display, unique } from "./workspaces.mjs"

const maxChoices = 512
const maxIdentifierLength = 256
const maxParameters = 16
const legacyEffortIds = new Set(["thought_level", "reasoning", "reasoning_effort", "effort"])

export function projectCatalog(capabilities) {
  if (!Array.isArray(capabilities?.harnesses)) return []

  const rows = capabilities.harnesses.map((row) => ({ id: row?.harness?.id, row }))
  return unique(rows)
    .map(({ row }) => projectProvider(row))
    .filter(Boolean)
}

export function availableParameters(configOptions) {
  if (!Array.isArray(configOptions)) return []
  return extraParameters(groupFields(configOptions))
}

export function selectFields(configOptions) {
  if (!Array.isArray(configOptions)) return []
  const { byId, byRole } = groupFields(configOptions)
  const result = []
  for (const entries of byId.values()) {
    const [field] = entries
    if (!uniqueId(field, byId) || !selectable(field)) continue
    const role = fieldRole(field)
    const mode = field.id === "mode" || field.category === "mode"
    if (!role && !mode) continue
    const single = role === "model" || role === "effort"
    if (single && byRole.get(role).length !== 1) continue
    result.push({ id: field.id, role: role ?? "mode", ...selection(field, "parameter") })
  }
  return result
}

function projectProvider(row) {
  if (!ready(row)) return undefined

  const fields = groupFields(row.configOptions)
  const model = singleSelect(fields, "model")
  if (!model) return undefined

  const level = singleSelect(fields, "effort")
  const { id, name } = row.harness
  const provider = {
    id,
    name: label(name) || id,
    models: model.options,
    efforts: level?.options ?? [],
    effort: level?.current ?? ""
  }
  if (model.current) provider.configured = model.current
  if (level?.name) provider.effort_title = level.name

  const parameters = extraParameters(fields)
  if (parameters.length) provider.parameters = parameters
  return provider
}

function ready(row) {
  const { harness, configOptions, inspectionFailed = false, unappliedConfigSelections = {} } = row
  return (
    harness?.readiness?.state === "ready" &&
    available(harness) &&
    inspectionFailed === false &&
    record(unappliedConfigSelections) &&
    Object.keys(unappliedConfigSelections).length === 0 &&
    Array.isArray(configOptions)
  )
}

function groupFields(configOptions) {
  const fields = configOptions.filter(record)
  return {
    byId: Map.groupBy(fields, (field) => field.id),
    byRole: Map.groupBy(fields, fieldRole)
  }
}

function fieldRole({ id, category }) {
  if (id === "mode" || category === "mode") return undefined
  if (id === "model" || category === "model") return "model"
  if (category === "thought_level") return "effort"
  if (legacyEffortIds.has(id)) return category ? undefined : "effort"
  return "parameter"
}

function singleSelect({ byRole, byId }, role) {
  const fields = byRole.get(role)
  if (fields?.length !== 1) return undefined

  const [field] = fields
  if (!selectable(field)) return undefined
  if (field.id !== undefined && !uniqueId(field, byId)) return undefined

  const selected = selection(field, role)
  if (!selected.options.length) return undefined
  return { name: label(field.name), ...selected }
}

function uniqueId({ id }, byId) {
  return (
    parameterText(id) &&
    id !== "prototype" &&
    !Object.hasOwn(Object.prototype, id) &&
    byId.get(id).length === 1
  )
}

function selectable(field) {
  return (
    available(field) &&
    (field.type === undefined || field.type === "select") &&
    (field.category == null || typeof field.category === "string") &&
    Array.isArray(field.options)
  )
}

function extraParameters({ byRole, byId }) {
  const fields = byRole.get("parameter") ?? []
  const candidates = fields
    .filter((field) => uniqueId(field, byId) && selectable(field))
    .map(parameterCandidate)
    .toSorted(parameterOrder)

  const parameters = []
  for (const { field, name } of candidates) {
    const { current, options } = selection(field, "parameter")
    if (!current) continue

    const speed = field.category === "speed" || field.id === "speed"
    parameters.push({ field: field.id, name, current, speed, options })
    if (parameters.length === maxParameters) break
  }
  return parameters
}

function parameterCandidate(field) {
  const name = label(field.name) || field.id
  return { field, name, order: categoryOrder(field.category) }
}

function categoryOrder(category) {
  if (category === "speed") return 0
  if (category === "model_config") return 1
  return 2
}

function parameterOrder(left, right) {
  if (left.order !== right.order) return left.order - right.order
  if (left.name === right.name) return 0
  return left.name < right.name ? -1 : 1
}

function selection(field, role) {
  const options = choices(field.options, role)
  const current = options.find((option) => option.id === field.currentValue)?.id
  return { current, options }
}

function choices(entries, role) {
  const models = role === "model"
  const validValue = models ? identifier : parameterText
  const items = new Map()
  for (const entry of entries) {
    for (const option of members(entry)) {
      if (!simpleChoice(option, validValue)) continue
      const id = option.value
      const enabled = available(entry) && available(option)
      if (!enabled || items.has(id)) {
        if (!models) items.set(id, undefined)
        continue
      }

      items.set(id, { id, name: label(option.name) || id })
      if (models && items.size === maxChoices) return [...items.values()]
    }
  }
  return [...items.values()].filter(Boolean).slice(0, maxChoices)
}

function members(entry) {
  if (!record(entry)) return []
  if (entry.options === undefined) return [entry]
  if (entry.value !== undefined || !Array.isArray(entry.options)) return []
  return entry.options
}

function simpleChoice(option, validValue) {
  return (
    record(option) &&
    option.options === undefined &&
    option.group === undefined &&
    validValue(option.value)
  )
}

function parameterText(value) {
  return identifier(value) && !/[\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
}

function identifier(value) {
  return (
    typeof value === "string" &&
    value.length <= maxIdentifierLength &&
    visible(value) &&
    value.trim() === value &&
    !/[\p{Cc}\p{Cs}]/u.test(value)
  )
}

function label(value) {
  const text = display(value)
  return visible(text) ? text : ""
}

function visible(value) {
  return /[^\s\p{Cf}]/u.test(value)
}

function available(item) {
  return (item.enabled === undefined || item.enabled === true) && !item.disabled && !item.blocked
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
