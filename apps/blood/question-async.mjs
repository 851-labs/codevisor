import { providerId } from "./question-fields.mjs"

function unpack(value) {
  if (!value.startsWith("[")) return undefined
  try {
    const tuple = JSON.parse(value)
    if (!Array.isArray(tuple) || tuple.length !== 3 || JSON.stringify(tuple) !== value)
      return undefined
    const [kind, id, index] = tuple
    if (kind !== "request_user_input_async" || !providerId(id)) return undefined
    if (!Number.isSafeInteger(index) || index < 0) return undefined
    return { id, index }
  } catch {
    return undefined
  }
}

export function codexAsync({ questionId, questions, autoResolutionMs }) {
  if (autoResolutionMs !== undefined) return false
  const seen = new Set()
  let current
  let last
  for (const field of questions) {
    if (!field.allowsOther || field.multiSelect !== undefined || field.header !== undefined)
      return false
    if (field.options.some((item) => item.description !== undefined)) return false
    const tuple = unpack(field.id)
    if (!tuple) return false
    if (current !== tuple.id) {
      if (seen.has(tuple.id) || (!seen.size && tuple.id !== questionId)) return false
      current = tuple.id
      seen.add(current)
      last = -1
    }
    if (tuple.index <= last) return false
    last = tuple.index
  }
  return seen.size > 0
}
