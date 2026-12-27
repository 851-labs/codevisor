import type { TranscriptBodyResource } from "@codevisor/api"
import { Effect } from "effect"

import type { ChatEntryRow, ChatRows } from "./chat-rows.js"
import { payloadGeneration } from "./json-column.js"

export const transcriptTextBlockSize = 8192

export const textPrefix = (text: string, count: number): string => {
  const end = Math.min(count, text.length)
  const last = text.charCodeAt(end - 1)
  return text.slice(0, end < text.length && last >= 0xd800 && last <= 0xdbff ? end - 1 : end)
}

export const appendTranscriptText = (
  rows: ChatRows,
  itemId: string,
  key: string,
  text: string,
  replace = false
) =>
  Effect.gen(function* () {
    if (replace) yield* rows.deleteTextChunks(itemId, key)
    const last = yield* rows.lastTextChunk(itemId, key)
    let position = last?.position ?? 0
    const baseOffset = last === undefined ? 0 : last.charOffset + last.text.length
    let offset = 0
    if (last !== undefined && last.text.length < transcriptTextBlockSize) {
      const take = textPrefix(text, transcriptTextBlockSize - last.text.length)
      yield* rows.putTextChunk(itemId, key, { ...last, text: last.text + take })
      offset = take.length
    }
    if (last !== undefined) position += 1
    while (offset < text.length) {
      const block = textPrefix(text.slice(offset), transcriptTextBlockSize)
      yield* rows.putTextChunk(itemId, key, {
        position: position++,
        charOffset: baseOffset + offset,
        text: block
      })
      offset += block.length
    }
    const entry = yield* rows.entry(itemId, key)
    if (entry !== undefined) {
      yield* rows.putEntry({
        ...entry,
        textLength: replace ? text.length : entry.textLength + text.length
      })
    }
  })

export const readTranscriptText = (rows: ChatRows, itemId: string, key: string, limit?: number) =>
  Effect.gen(function* () {
    const blocks: string[] = []
    let remaining = limit ?? Number.MAX_SAFE_INTEGER
    let from = 0
    for (;;) {
      const page = yield* rows.textChunks(itemId, key, from, 16)
      for (const chunk of page) {
        const text = textPrefix(chunk.text, remaining)
        blocks.push(text)
        remaining -= text.length
        if (remaining <= 0 || text.length < chunk.text.length) return blocks.join("")
      }
      if (page.length < 16) return blocks.join("")
      from = page[page.length - 1]!.position + 1
    }
  })

export const transcriptTextResource = (rows: ChatRows, itemId: string, key: string) =>
  Effect.gen(function* () {
    const entry = yield* rows.entry(itemId, key)
    if (entry === undefined) return undefined
    const last = yield* rows.lastTextChunk(itemId, key)
    return textResourceForEntry(itemId, key, entry, last === undefined ? 0 : last.position + 1)
  })

export const textResourceForEntry = (
  itemId: string,
  entryKey: string,
  entry: Pick<ChatEntryRow, "revision" | "textLength" | "payload">,
  pageCount: number
): TranscriptBodyResource => ({
  itemId,
  entryKey,
  fields: [
    {
      name: "text",
      revision: entry.revision,
      encoding: "text",
      sizeBytes: entry.textLength * 2,
      pageCount,
      generation: payloadGeneration(entry.payload, entry.revision)
    }
  ]
})
