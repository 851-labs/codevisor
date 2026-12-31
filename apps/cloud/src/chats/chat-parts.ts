import type { ChatRows } from "@codevisor/chat-store"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"

import { pairKey, type ChatUnit } from "./chat-unit.js"

const partKinds = ["text", "plan"] as const

export const chatParts = (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  unit: ChatUnit
): Pick<ChatRows, "part" | "putPart"> => {
  const load = async (itemId: string) => {
    const part = schema.cloudChatPart
    const rows = await tx
      .select({ kind: part.kind, revision: part.revision, sealed: part.sealed })
      .from(part)
      .where(and(eq(part.chatId, chatId), eq(part.itemId, itemId)))
    for (const kind of partKinds) {
      const row = rows.find((candidate) => candidate.kind === kind)
      const key = pairKey(itemId, kind)
      unit.parts.set(key, null)
      unit.partRevisions.set(key, row?.revision ?? 0)
      if (row === undefined) continue
      const address = chatAddress(chatId, "part", itemId, kind)
      unit.parts.set(key, await cipher.open(address, row.sealed))
    }
  }

  return {
    part: (itemId, kind) =>
      Effect.promise(async () => {
        const key = pairKey(itemId, kind)
        if (!unit.parts.has(key)) await load(itemId)
        return unit.parts.get(key) ?? undefined
      }),
    putPart: (itemId, kind, text) =>
      Effect.promise(async () => {
        const key = pairKey(itemId, kind)
        if (!unit.parts.has(key)) await load(itemId)
        unit.partRevisions.set(key, (unit.partRevisions.get(key) ?? 0) + 1)
        unit.parts.set(key, text)
        unit.dirtyParts.set(key, text)
      })
  }
}
