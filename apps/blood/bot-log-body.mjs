import { isDeepStrictEqual } from "node:util"

import { readBody } from "./answer-bodies.mjs"
import { publicSource, textField } from "./conversation-visibility.mjs"
import { safeDraft, unrestricted } from "./provisional-answer.mjs"
import { validId } from "./records.mjs"

const limit = 65536
const stride = 8192

function eligible(owner, item, copy, field) {
  if (!field || item.sessionId !== owner.session || !validId(item.id) || !safeDraft(item.id))
    return false
  if (item.role !== "assistant" && item.role !== "user") return false
  if (
    item.isGenerating !== false ||
    typeof item.text !== "string" ||
    item.text.length < 23999 ||
    !safeDraft(item.text)
  )
    return false
  if (!publicSource(item, item.role) || !unrestricted(item)) return false
  if (
    copy !== undefined &&
    (!copy ||
      !Object.keys(copy).every(
        (key) => Object.hasOwn(item, key) && isDeepStrictEqual(item[key], copy[key])
      ) ||
      copy.text !== item.text)
  )
    return false
  const size = field.sizeBytes / 2
  if (
    !Number.isSafeInteger(field.sizeBytes) ||
    !Number.isSafeInteger(size) ||
    size > limit ||
    size <= item.text.length
  )
    return false
  if (
    !Number.isSafeInteger(field.pageCount) ||
    field.pageCount < Math.ceil(size / stride) ||
    field.pageCount > Math.ceil(size / (stride - 1))
  )
    return false
  return (
    Number.isSafeInteger(field.generation) &&
    field.generation >= 0 &&
    Number.isSafeInteger(field.revision) &&
    field.revision >= 0 &&
    item.textResource.entryKey.length <= 530
  )
}

export async function completeBotBodies(get, owner, page, only) {
  if (!publicSource(page) || !unrestricted(page) || !Array.isArray(page.items)) return page
  const { items, conversation } = page
  if (
    conversation !== undefined &&
    (!Array.isArray(conversation) || conversation.length !== items.length)
  )
    return page
  let result = page
  let budget
  for (const [i, item] of items.entries()) {
    if (!item?.textResource || (only !== undefined && item.id !== only)) continue
    const field = textField(item)
    const copy = conversation?.[i]
    if (!eligible(owner, item, copy, field)) continue
    budget ??= { left: 32, signal: AbortSignal.timeout(7000) }
    if (budget.left < field.pageCount) continue
    const info = {
      key: item.textResource.entryKey,
      units: field.sizeBytes / 2,
      revision: field.generation,
      max: field.pageCount,
      count: field.pageCount
    }
    const text = await readBody(item, info, get, budget).catch(() => undefined)
    if (!text) continue
    if (result === page)
      result = {
        ...page,
        items: [...items],
        ...(conversation && { conversation: [...conversation] })
      }
    result.items[i] = { ...item, text }
    if (copy) result.conversation[i] = { ...copy, text }
  }
  return result
}
