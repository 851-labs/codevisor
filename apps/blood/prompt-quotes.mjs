import { isDeepStrictEqual } from "node:util"

import { maxPromptBytes } from "./prompt-input.mjs"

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
      if (
        latest.eventCursor !== page.eventCursor ||
        !isDeepStrictEqual(latest.items, page.items) ||
        !isDeepStrictEqual(latest.conversation, page.conversation)
      )
        throw new Error("Quote source changed")
    }
  }
}
