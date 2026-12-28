import {
  AgentItemKind,
  decode,
  TranscriptBodyPage,
  TranscriptBodyResource,
  TranscriptItemDetails,
  TranscriptPage,
  type AgentItem,
  type AgentSearchHit,
  type AgentSearchResult,
  type BranchDiffTotals,
  type TranscriptItem
} from "@codevisor/api"
import { jsonRecord, parseJsonRecord, stringField, type JsonRecord } from "@codevisor/chat-store"
import { HttpFailure } from "@codevisor/machine-routes"
import type { CheckoutService } from "@codevisor/worktrees"
import { Schema } from "effect"
import { z } from "zod"

import type { ChatBindings } from "./chat-bindings.js"
import { assignedChat } from "./chat-control-state.js"
import type { sessionRequest } from "./session-routes.js"

type SessionRequest = ReturnType<typeof sessionRequest>
type Read = (action: string, params?: Record<string, string>) => Promise<unknown>
type Entry = TranscriptItemDetails["entries"][number]

interface TranscriptRecord {
  readonly itemId: string
  readonly kind: AgentItemKind
  readonly at: string
  readonly payload: JsonRecord
}

const transcriptPageSize = 16
const defaultSearchLast = 20
const maxSearchLast = 200
const snippetRadius = 80

export const searchAgentTranscript = async (
  request: SessionRequest,
  agentId: string,
  args: unknown,
  signal?: AbortSignal
): Promise<AgentSearchResult> => {
  const read = sessionReader(request, agentId, signal)
  const filters = searchFilters(args)
  const items: AgentSearchHit[] = []
  let { before, skip } = filters.cursor

  for (;;) {
    const page = await transcriptPage(read, before)
    let matched = 0
    for await (const hit of matchingHits(read, page.items, filters)) {
      if (items.length === filters.last) {
        const boundary = before ?? page.items.at(-1)!.sequence + 1
        return { items, next: encodeCursor(boundary, matched) }
      }
      if (matched >= skip) items.push(hit)
      matched += 1
    }

    before = page.older
    if (before === undefined) return { items }
    if (items.length === filters.last) return { items, next: encodeCursor(before, 0) }
    skip = 0
  }
}

export const readAgentItem = async (
  request: SessionRequest,
  agentId: string,
  args: unknown,
  signal?: AbortSignal
): Promise<AgentItem> => {
  const read = sessionReader(request, agentId, signal)
  const { itemId } = itemArgs.parse(args)
  let before: number | undefined
  do {
    const page = await transcriptPage(read, before)
    for (const item of page.items) {
      const candidate = item.id === itemId || itemId.startsWith(item.id + ":")
      if (!candidate) continue
      const record = (await recordsFor(read, item)).find((entry) => entry.itemId === itemId)
      if (record) return agentItem(await withBodies(read, record))
    }
    before = page.older
  } while (before !== undefined)
  throw new HttpFailure(404, `Item not found: ${itemId}`)
}

export const agentBranchDiff = async (
  request: SessionRequest,
  agentId: string,
  bindings: ChatBindings,
  checkouts: Pick<CheckoutService, "gitBranchDiffTotals">
): Promise<BranchDiffTotals | null> => {
  const { cwd } = await assignedChat(bindings, request)(z.uuid().parse(agentId))
  if (!cwd) return null

  return (await checkouts.gitBranchDiffTotals(cwd)) ?? null
}

const sessionReader = (request: SessionRequest, agentId: string, signal?: AbortSignal): Read => {
  z.uuid().parse(agentId)
  return async (action, params) => {
    signal?.throwIfAborted()
    let query = ""
    if (params) query = "?" + new URLSearchParams(params).toString()
    const result = await request(agentId, action, query)
    signal?.throwIfAborted()
    return result
  }
}

const itemArgs = z.object({ itemId: z.string().min(1) })
const searchArgs = z.object({
  query: z.string().optional(),
  kinds: z.string().optional(),
  tool: z.string().optional(),
  last: z.number().default(defaultSearchLast),
  next: z.string().optional()
})

const searchFilters = (args: unknown) => {
  const { query, tool, last, kinds, next } = searchArgs.parse(args)
  if (!Number.isSafeInteger(last) || last < 1)
    throw new HttpFailure(400, "last must be a positive integer")
  return {
    query: query?.toLowerCase() || undefined,
    tool: tool?.toLowerCase() || undefined,
    last: Math.min(last, maxSearchLast),
    kinds: searchKinds(kinds),
    cursor: decodeCursor(next)
  }
}
type Filters = ReturnType<typeof searchFilters>

const isKind = Schema.is(AgentItemKind)

const searchKinds = (raw?: string) => {
  const kinds = (raw ?? "")
    .split(",")
    .map((kind) => kind.trim())
    .filter(Boolean)
  if (!kinds.length) return undefined
  const invalid = kinds.filter((kind) => !isKind(kind))
  if (invalid.length) throw new HttpFailure(400, `Unknown kinds: ${invalid.join(", ")}`)
  return new Set(kinds.filter(isKind))
}

const cursor = z.object({ before: z.int().nonnegative().optional(), skip: z.int().nonnegative() })

const encodeCursor = (before: number, skip: number) =>
  Buffer.from(JSON.stringify({ before, skip })).toString("base64url")

const decodeCursor = (next?: string): z.infer<typeof cursor> => {
  if (!next) return { skip: 0 }
  const parsed = cursor.safeParse(parseJsonRecord(Buffer.from(next, "base64url").toString()))
  if (!parsed.success)
    throw new HttpFailure(400, "next must be a cursor returned by an earlier search")
  return parsed.data
}

const transcriptPage = async (read: Read, before?: number) => {
  const params: Record<string, string> = { limit: String(transcriptPageSize) }
  if (before !== undefined) params.before = String(before)
  const { items, hasMore, nextBefore } = decode(TranscriptPage)(await read("transcript", params))
  if (!hasMore) return { items, older: undefined }

  const older = Number(nextBefore)
  const advances = Number.isSafeInteger(older) && older >= 0 && older < (before ?? Infinity)
  if (!advances) throw new HttpFailure(502, "Invalid transcript cursor")
  return { items, older }
}

async function* matchingHits(read: Read, items: readonly TranscriptItem[], filters: Filters) {
  for (const item of items.toReversed()) {
    if (hasDetails(item) && !acceptsDetails(filters)) continue
    for (const record of await recordsFor(read, item)) {
      if (filters.kinds && !filters.kinds.has(record.kind)) continue
      if (filters.tool && !matchesTool(record, filters.tool)) continue
      const hit = await searchHit(read, record, filters.query)
      if (hit) yield hit
    }
  }
}

const hasDetails = (item: TranscriptItem) => item.role === "assistant" && item.hasDetails
const acceptsDetails = ({ kinds }: Filters) => !kinds || kinds.has("tool") || kinds.has("assistant")

const recordsFor = async (read: Read, item: TranscriptItem): Promise<TranscriptRecord[]> => {
  if (!hasDetails(item))
    return [
      {
        itemId: item.id,
        kind: item.origin === undefined ? item.role : "event",
        at: item.createdAt,
        payload: { text: item.text, detailResource: item.textResource }
      }
    ]

  const entries = await detailEntries(read, item.id)
  return entries.flatMap(({ key, payload }) => {
    const data = jsonRecord(payload)
    if (!data) return []
    const kind = entryKind(data.sessionUpdate)
    if (!kind) return []
    return [{ itemId: `${item.id}:${key}`, at: item.createdAt, kind, payload: data }]
  })
}

const entryKind = (update: unknown): AgentItemKind | undefined => {
  if (update === "agent_message_patch") return "assistant"
  if (update === "tool_call" || update === "tool_call_update") return "tool"
  return undefined
}

const detailEntries = async (read: Read, itemId: string) => {
  const path = `transcript/${encodeURIComponent(itemId)}/details`
  const entries = new Map<string, Entry>()
  const seen = new Set<string>()
  let after: string | undefined
  for (;;) {
    const params = after === undefined ? undefined : { after }
    const page: TranscriptItemDetails = decode(TranscriptItemDetails)(await read(path, params))
    for (const entry of page.entries) {
      if (!entries.has(entry.key)) entries.set(entry.key, entry)
    }
    after = page.nextAfter
    if (after === undefined) break
    if (seen.has(after)) throw new HttpFailure(502, "Repeated transcript detail cursor")
    seen.add(after)
  }
  return [...entries.values()].toSorted((a, b) => b.position - a.position)
}

const matchesTool = (record: TranscriptRecord, tool: string) => {
  if (record.kind !== "tool") return false
  const { title, kind } = record.payload
  return [title, kind].join(" ").toLowerCase().includes(tool)
}

const searchHit = async (
  read: Read,
  record: TranscriptRecord,
  query?: string
): Promise<AgentSearchHit | undefined> => {
  let text = searchText(record)
  if (query && !text.toLowerCase().includes(query)) {
    const full = await withBodies(read, record)
    if (full === record) return undefined
    text = searchText(full)
    if (!text.toLowerCase().includes(query)) return undefined
  }

  const { itemId, kind, at, payload } = record
  const hit = { itemId, kind, at, snippet: snippet(text, query) }
  if (kind === "tool") return { ...hit, tool: textOf(payload.title) }
  return hit
}

const snippet = (text: string, query?: string) => {
  const flat = text.replaceAll(/\s+/g, " ").trim()
  const match = query?.replaceAll(/\s+/g, " ") ?? ""
  const index = Math.max(0, flat.toLowerCase().indexOf(match))
  const start = Math.max(0, index - snippetRadius)
  const end = index + match.length + snippetRadius
  return `${start ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`
}

const searchText = ({ kind, payload }: TranscriptRecord) => {
  if (kind !== "tool") return textOf(payload.text)
  return [payload.title, payload.kind, payload.rawInput, payload.rawOutput].map(textOf).join("\n")
}

const textOf = (value: unknown): string => {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return value
  return JSON.stringify(value)
}

const agentItem = ({ itemId, kind, at, payload }: TranscriptRecord): AgentItem => {
  if (kind !== "tool") return { itemId, kind, at, text: textOf(payload.text) }
  return {
    itemId,
    kind,
    at,
    tool: stringField(payload, "title"),
    status: stringField(payload, "status"),
    input: payload.rawInput,
    output: payload.rawOutput
  }
}

const isResource = Schema.is(TranscriptBodyResource)
const toolFields = new Set(["title", "kind", "status", "rawInput", "rawOutput"])

const needsBody = (
  { kind, payload }: TranscriptRecord,
  field: TranscriptBodyResource["fields"][number]
) => {
  if (field.pageCount === 0) return false
  if (kind === "tool") return toolFields.has(field.name)
  if (field.name !== "text") return false
  const text = stringField(payload, "text") ?? ""
  if (field.generation !== undefined) return Buffer.byteLength(text, "utf16le") !== field.sizeBytes
  return text.length !== payload.totalLength
}

const withBodies = async (read: Read, record: TranscriptRecord): Promise<TranscriptRecord> => {
  const resource = record.payload.detailResource
  if (!isResource(resource)) return record

  const payload = { ...record.payload }
  for (const field of resource.fields) {
    if (!needsBody(record, field)) continue
    const text = await fullBody(read, resource, field.name)
    payload[field.name] = field.encoding === "json" ? JSON.parse(text) : text
  }
  return { ...record, payload }
}

const fullBody = async (read: Read, resource: TranscriptBodyResource, field: string) => {
  const path = `transcript/${encodeURIComponent(resource.itemId)}/body`
  const chunks: string[] = []
  let position = 0
  for (;;) {
    const params = { key: resource.entryKey, field, position: String(position) }
    const page = decode(TranscriptBodyPage)(await read(path, params))
    chunks.push(page.text)
    if (page.nextPosition === undefined) return chunks.join("")
    if (page.nextPosition <= position) throw new HttpFailure(502, "Invalid transcript body cursor")
    position = page.nextPosition
  }
}
