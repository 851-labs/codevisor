import {
  ATTACHMENT_URL_ORIGIN,
  markdownFileReferences,
  type ChatWrites
} from "@codevisor/chat-core"
import {
  assistantMessageOwner,
  jsonRecord,
  parseItemAttachments,
  serializeAttachments
} from "@codevisor/chat-store"
import { Effect } from "effect"
import { z } from "zod"

import type { PostgresChatRows } from "./postgres-chat-rows.js"
import { promptAttachment } from "./prompt-attachments.js"

const captures = z
  .array(z.object({ target: z.string().max(4096), attachment: promptAttachment }))
  .max(1024)
export const appendWithArtifacts =
  (writes: ChatWrites, rows: PostgresChatRows, serverId: string): ChatWrites["append"] =>
  (kind, value) => {
    const payload = jsonRecord(value)
    if (
      kind !== "session.output" ||
      payload?.sessionUpdate !== "agent_message_chunk" ||
      !payload.runnerFiles
    )
      return writes.append(kind, value)
    const { runnerFiles, ...chunk } = payload
    return Effect.gen(function* () {
      yield* writes.append(kind, chunk)
      const files = captures.safeParse(runnerFiles)
      if (!files.success || !files.data.length) return
      const current = (yield* rows.chatState).currentItemId
      if (!current) return
      const itemId = yield* assistantMessageOwner(rows, current, chunk.messageId)
      const entryKey = yield* rows.head(itemId, "")
      if (!entryKey) return
      const source = yield* writes.assistantText(itemId, entryKey)
      const item = yield* rows.item(itemId)
      if (!source || !item || item.role !== "assistant") return
      let markdown = source
      const attachments = [...(parseItemAttachments(item.attachments) ?? [])]
      const byTarget = new Map(files.data.map((file) => [file.target, file.attachment]))
      for (const ref of markdownFileReferences(source).toReversed()) {
        const file = byTarget.get(ref.target)
        if (!file) continue
        const url =
          ATTACHMENT_URL_ORIGIN +
          file.fileId +
          (ref.embedded ? "" : "?name=" + encodeURIComponent(file.name))
        markdown = markdown.slice(0, ref.start) + url + markdown.slice(ref.end)
        if (!attachments.some((a) => a.fileId === file.fileId)) attachments.push(file)
      }
      if (markdown === source) return
      yield* rows.putItem({
        ...item,
        attachments: serializeAttachments(attachments),
        revision: item.revision + 1
      })
      yield* writes.append("session.output", {
        sessionUpdate: "assistant_text_rewritten",
        itemId,
        entryKey,
        markdown,
        attachments,
        serverId
      })
    })
  }
