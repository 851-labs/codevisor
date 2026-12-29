const maxIdentifierLength = 256
const legacyEffortIds = new Set(["thought_level", "reasoning", "reasoning_effort", "effort"])

export function fieldRole({ id, category }) {
  if (id === "mode" || category === "mode") return undefined
  if (id === "model" || category === "model") return "model"
  if (category === "thought_level") return "effort"
  if (legacyEffortIds.has(id)) return category ? undefined : "effort"
  return "parameter"
}

export function fieldId(id) {
  return parameterText(id) && id !== "prototype" && !Object.hasOwn(Object.prototype, id)
}

export function selectable(field) {
  if (!fieldId(field.id) || !available(field)) return false
  if (field.type !== undefined && field.type !== "select") return false
  if (field.category != null && typeof field.category !== "string") return false
  return typeof field.currentValue === "string" && Array.isArray(field.options)
}

export function fieldChoices(field, role) {
  const strict = role === "model" || role === "effort"
  const validValue = role === "model" ? identifier : parameterText
  const items = new Map()
  for (const entry of field.options) {
    const choices = members(entry)
    if (!choices && strict) return undefined
    for (const option of choices ?? []) {
      if (!simpleChoice(option)) {
        if (strict) return undefined
        continue
      }
      if (!validValue(option.value)) continue
      const id = option.value
      const uniqueEnabled = !items.has(id) && available(entry) && available(option)
      items.set(id, uniqueEnabled ? option : undefined)
    }
  }
  return items
}

function members(entry) {
  if (!record(entry)) return undefined
  if (entry.options === undefined) return [entry]
  if (entry.value !== undefined || !Array.isArray(entry.options)) return undefined
  return entry.options
}

function simpleChoice(option) {
  return (
    record(option) &&
    option.options === undefined &&
    option.group === undefined &&
    typeof option.value === "string"
  )
}

export function parameterText(value) {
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

export function visible(value) {
  return /[^\s\p{Cf}]/u.test(value)
}

export function available(item) {
  return (item.enabled === undefined || item.enabled === true) && !item.disabled && !item.blocked
}

export function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
