import { isDeepStrictEqual } from "node:util"

import { maxPromptBytes } from "./prompt-input.mjs"

function sameInput(page, latest, running) {
  if (latest.eventCursor === page.eventCursor)
    return (
      isDeepStrictEqual(latest.items, page.items) &&
      isDeepStrictEqual(latest.conversation, page.conversation)
    )
  if (
    !running ||
    !Number.isSafeInteger(latest.eventCursor) ||
    latest.eventCursor < page.eventCursor
  )
    return false
  const before = page.items.at(-1)
  const after = latest.items?.at(-1)
  if (
    !before?.isGenerating ||
    !after?.isGenerating ||
    before.id !== after.id ||
    before.sequence !== after.sequence ||
    after.revision < before.revision
  )
    return false
  return ["items", "conversation"].every(
    (key) =>
      Array.isArray(page[key]) &&
      Array.isArray(latest[key]) &&
      isDeepStrictEqual(page[key].slice(0, -1), latest[key].slice(0, -1))
  )
}

export async function prepareQuotes(entry, page, resolve) {
  const { quotes, text } = entry.input
  if (!quotes) return undefined
  const tags = await resolve(entry.route, page, quotes)
  if (typeof tags !== "string" || tags.length === 0) throw new Error("Missing quote")
  const wire = text ? tags + "\n\n" + text : tags
  if (Buffer.byteLength(wire) > maxPromptBytes || (entry.body && wire !== entry.body.text))
    throw new Error("Quoted prompt changed")
  return {
    wire,
    validate(latest) {
      if (!sameInput(page, latest, entry.turn)) throw new Error("Quote source changed")
    }
  }
}
