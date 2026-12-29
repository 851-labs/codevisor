import {
  available,
  fieldRole,
  fieldChoices,
  record,
  selectable,
  visible
} from "./capability-fields.mjs"
import { display, unique } from "./workspaces.mjs"

const maxChoices = 512
const maxParameters = 16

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
    if (!selectableField(field, byId)) continue
    const role = fieldRole(field)
    const mode = field.id === "mode" || field.category === "mode"
    if (!role && !mode) continue
    const single = role === "model" || role === "effort"
    if (single && byRole.get(role).length !== 1) continue
    const selected = selection(field, role ?? "mode")
    if (single && !selected.options.length) continue
    result.push({ id: field.id, role: role ?? "mode", ...selected })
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
    Array.isArray(configOptions) &&
    configOptions.every(record)
  )
}

function groupFields(configOptions) {
  const fields = configOptions.filter(record)
  return {
    byId: Map.groupBy(fields, (field) => field.id),
    byRole: Map.groupBy(fields, fieldRole)
  }
}

function singleSelect({ byRole, byId }, role) {
  const fields = byRole.get(role)
  if (fields?.length !== 1) return undefined

  const [field] = fields
  if (!selectableField(field, byId)) return undefined

  const selected = selection(field, role)
  if (!selected.options.length) return undefined
  return { name: label(field.name), ...selected }
}

function selectableField(field, byId) {
  return selectable(field) && byId.get(field.id).length === 1
}

function extraParameters({ byRole, byId }) {
  const fields = byRole.get("parameter") ?? []
  const candidates = fields
    .filter((field) => selectableField(field, byId))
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
  const items = fieldChoices(field, role)
  const options = items ? displayChoices(items) : []
  const current = options.find((option) => option.id === field.currentValue)?.id
  return { current, options }
}

function displayChoices(items) {
  const result = []
  for (const option of items.values()) {
    if (!option) continue
    result.push({ id: option.value, name: label(option.name) || option.value })
    if (result.length === maxChoices) break
  }
  return result
}

function label(value) {
  const text = display(value)
  return visible(text) ? text : ""
}
