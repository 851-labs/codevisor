import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { queueText } from "./conversation.mjs"
import { timestamp, validId } from "./records.mjs"
import { validAttachments } from "./upload-rules.mjs"

const maxBytes = 48 * 1024
export const queueLimit = 64
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

export function following(detail) {
  return (
    detail?.session?.sidebarState === "inProgress" ||
    detail?.items?.some((item) => item.isGenerating === true) ||
    (detail?.promptQueue?.length ?? 0) > 0
  )
}

export async function readQueue(route, page, get) {
  const session = page.session
  if (
    session.id !== route.id ||
    session.checkoutId !== route.checkout ||
    session.cwd !== route.root
  )
    return undefined
  if (!following(page)) return []
  const rows = await get("sessions/" + session.id + "/queue").catch(() => undefined)
  return promptSnapshot(page, rows)
}

export function promptSnapshot(page, rows) {
  const { origin, ...session } = page?.session ?? {}
  const id = session.id
  if (origin !== "codevisor" || !validId(id) || !publicSource(page) || !publicSource(session))
    return undefined
  if (!Array.isArray(rows) || !Array.isArray(page.promptQueue) || !Array.isArray(page.items))
    return undefined
  const seen = new Set(
    page.items.flatMap((item) =>
      typeof item?.messageId === "string" ? [item.messageId.toLowerCase()] : []
    )
  )
  let pending = 0
  for (const item of rows) {
    if (!validId(item?.id) || item.sessionId !== id || seen.has(item.id.toLowerCase()))
      return undefined
    seen.add(item.id.toLowerCase())
    if (!timestamp(item.createdAt) || !timestamp(item.updatedAt)) return undefined
    if (item.steered === true) {
      if (pending) return undefined
    } else {
      if (item.steered !== undefined && item.steered !== false) return undefined
      if (!isDeepStrictEqual(item, page.promptQueue[pending++])) return undefined
    }
  }
  return pending === page.promptQueue.length ? rows : undefined
}

function card(item) {
  const attachments = item.attachments === undefined ? [] : item.attachments
  if (!validAttachments(attachments)) return undefined
  const text = queueText(item)
  if (text === undefined || (!text.trim() && !attachments.length)) return undefined
  const limit = item.steered ? 4096 : 512
  const end = text.length > limit ? graphemes.segment(text).containing(limit).index : text.length
  const preview = end === text.length ? text : text.slice(0, end) + "…"
  return { id: item.id, text: preview, files: attachments.length, steered: item.steered === true }
}

export function queueView(rows) {
  if (!rows?.length) return {}
  const prompts = []
  let bytes = 64
  let more = 0
  let waiting = 0
  for (const item of rows) {
    const row = card(item)
    if (!row) continue
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1
    if (bytes > maxBytes || prompts.length === queueLimit) {
      if (row.steered) waiting++
      else more++
    } else prompts.push(row)
  }
  if (!prompts.length) return {}
  const view = { prompts }
  if (more) view.queue_more = more
  if (waiting) view.waiting_more = waiting
  return view
}
