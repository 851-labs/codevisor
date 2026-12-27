import type { TranscriptBodyPage } from "@codevisor/api"
import { payloadGeneration } from "@codevisor/chat-store"
import { chatAddress } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, asc, eq, gte } from "drizzle-orm"

import { SandboxFailure } from "../sandboxes/errors.js"
import type { LoadedSession } from "./machine-session.js"

export const sessionBody = async (
  db: CloudQueries,
  { chat: { chatId }, cipher }: LoadedSession,
  itemId: string,
  query: Record<string, string>
): Promise<TranscriptBodyPage> => {
  const { key, field } = query
  const position = Number(query.position ?? 0)
  if (key === undefined || field === undefined || !Number.isSafeInteger(position) || position < 0) {
    throw new SandboxFailure(400, "Invalid transcript body cursor")
  }
  const page = await sealedBodyPage(db, chatId, itemId, key, field, position)
  if (!page) throw new SandboxFailure(404, "Transcript body not found")

  const { encoding, nextPosition } = page
  const cursor = {
    encoding,
    position: page.position,
    ...(nextPosition === undefined ? {} : { nextPosition })
  }
  if ("sealedEntry" in page) {
    const metadata = await cipher.open(chatAddress(chatId, "entry", itemId, key), page.sealedEntry)
    const text = await cipher.open(
      chatAddress(chatId, "chunk", itemId, key, page.position),
      page.sealed
    )
    return { ...cursor, revision: payloadGeneration(metadata, page.entryRevision), text }
  }
  const text = await cipher.open(
    chatAddress(chatId, "body", itemId, key, field, page.position),
    page.sealed
  )
  return { ...cursor, revision: page.revision, text }
}

export const sealedBodyPage = async (
  db: CloudQueries,
  chatId: string,
  itemId: string,
  entryKey: string,
  field: string,
  from: number
) => {
  if (field === "text") {
    const page = await textBodyPage(db, chatId, itemId, entryKey, from)
    if (page) return page
  }
  return fieldBodyPage(db, chatId, itemId, entryKey, field, from)
}

const textBodyPage = async (
  db: CloudQueries,
  chatId: string,
  itemId: string,
  entryKey: string,
  from: number
) => {
  const entry = schema.cloudChatEntry
  const [owner] = await db
    .select({
      revision: entry.revision,
      sealed: entry.sealed,
      category: entry.category
    })
    .from(entry)
    .where(and(eq(entry.chatId, chatId), eq(entry.itemId, itemId), eq(entry.entryKey, entryKey)))
  if (owner === undefined || (owner.category !== "text" && owner.category !== "plan"))
    return undefined
  const chunk = schema.cloudChatTextChunk
  const chunks = await db
    .select({ position: chunk.position, sealed: chunk.sealed })
    .from(chunk)
    .where(
      and(
        eq(chunk.chatId, chatId),
        eq(chunk.itemId, itemId),
        eq(chunk.entryKey, entryKey),
        gte(chunk.position, from)
      )
    )
    .orderBy(asc(chunk.position))
    .limit(2)
  const [first, next] = chunks
  if (first === undefined) return undefined
  return {
    encoding: "text" as const,
    entryRevision: owner.revision,
    sealedEntry: owner.sealed,
    position: first.position,
    sealed: first.sealed,
    ...(next === undefined ? {} : { nextPosition: next.position })
  }
}

const fieldBodyPage = async (
  db: CloudQueries,
  chatId: string,
  itemId: string,
  entryKey: string,
  field: string,
  from: number
) => {
  const body = schema.cloudChatBodyField
  const [owner] = await db
    .select({ revision: body.revision, encoding: body.encoding })
    .from(body)
    .where(
      and(
        eq(body.chatId, chatId),
        eq(body.itemId, itemId),
        eq(body.entryKey, entryKey),
        eq(body.field, field)
      )
    )
  if (owner === undefined) return undefined
  const chunk = schema.cloudChatBodyChunk
  const chunks = await db
    .select({ position: chunk.position, sealed: chunk.sealed })
    .from(chunk)
    .where(
      and(
        eq(chunk.chatId, chatId),
        eq(chunk.itemId, itemId),
        eq(chunk.entryKey, entryKey),
        eq(chunk.field, field),
        gte(chunk.position, from)
      )
    )
    .orderBy(asc(chunk.position))
    .limit(2)
  const [first, next] = chunks
  if (first === undefined) return undefined
  return {
    encoding: owner.encoding === "json" ? ("json" as const) : ("text" as const),
    revision: owner.revision,
    position: first.position,
    sealed: first.sealed,
    ...(next === undefined ? {} : { nextPosition: next.position })
  }
}
