import type { Effect } from "effect"

import type { OpenAssistantText } from "./assistant-texts.js"
import { attempt, type DatabaseError } from "./errors.js"
import { canonicalUuid } from "./ids.js"
import { rowReader, text } from "./row-reader.js"
import type { ServiceContext } from "./service-context.js"

export interface PendingTextCapture extends OpenAssistantText {
  readonly sessionId: string
}

export interface PendingTextCapturesService {
  readonly markTextCapturesPending: (
    texts: ReadonlyArray<OpenAssistantText>
  ) => Effect.Effect<void, DatabaseError>
  readonly listPendingTextCaptures: Effect.Effect<ReadonlyArray<PendingTextCapture>, DatabaseError>
  readonly clearTextCaptures: (
    texts: ReadonlyArray<OpenAssistantText>
  ) => Effect.Effect<void, DatabaseError>
}

export const makePendingTextCapturesService = ({
  sqlite
}: ServiceContext): PendingTextCapturesService => ({
  markTextCapturesPending: (texts) =>
    attempt("markTextCapturesPending", () => {
      const mark = sqlite.prepare(captureSql.mark)
      for (const capture of texts)
        mark.run(capture.itemId, capture.entryKey, capture.parentToolCallId)
    }),
  listPendingTextCaptures: attempt("listPendingTextCaptures", () =>
    captureRows.all(sqlite.prepare(captureSql.list).all()).map((row) => ({
      sessionId: canonicalUuid(row.session_id),
      itemId: row.item_id,
      entryKey: row.entry_key,
      parentToolCallId: row.parent_id
    }))
  ),
  clearTextCaptures: (texts) =>
    attempt("clearTextCaptures", () => {
      const clear = sqlite.prepare(captureSql.clear)
      for (const capture of texts) clear.run(capture.itemId, capture.entryKey)
    })
})

const captureRows = rowReader({ session_id: text, item_id: text, entry_key: text, parent_id: text })

const captureSql = {
  mark: `insert into pending_text_captures (item_id, entry_key, parent_id) values (?, ?, ?)
         on conflict (item_id, entry_key) do nothing`,
  list: `select items.session_id, captures.item_id, captures.entry_key, captures.parent_id
         from pending_text_captures captures join chat_items items on items.id = captures.item_id
         order by items.session_id, captures.item_id, captures.entry_key`,
  clear: "delete from pending_text_captures where item_id = ? and entry_key = ?"
}
