import { parseJsonRecord, renderChatItem } from "@codevisor/chat-store"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"

import type { ChatCipher } from "./chat-cipher.js"
import { chatAddress } from "./chat-flush.js"
import type { PostgresChatRows } from "./postgres-chat-rows.js"

export const renderTouchedItems = (tx: CloudQueries, cipher: ChatCipher, rows: PostgresChatRows) =>
  Effect.gen(function* () {
    yield* rows.flush
    const pending = parseJsonRecord((yield* rows.sessionValue("pendingQuestion")) ?? "")
    const pendingQuestionId =
      typeof pending?.questionId === "string" ? pending.questionId : undefined
    for (const itemId of rows.touchedItems()) {
      const rendered = yield* renderChatItem(rows, itemId, pendingQuestionId)
      if (rendered === undefined) continue
      const sealed = yield* Effect.promise(() =>
        cipher.seal(chatAddress(rows.chatId, "rendered", itemId), JSON.stringify(rendered.item))
      )
      const item = schema.cloudChatItem
      yield* Effect.promise(() =>
        tx
          .update(item)
          .set({ rendered: sealed, renderable: rendered.renderable })
          .where(and(eq(item.chatId, rows.chatId), eq(item.itemId, itemId)))
      )
    }
  })
