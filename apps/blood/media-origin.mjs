import { publicSnapshot } from "./conversation.mjs"
import { validHistory } from "./delivery-echo.mjs"
import { messageMedia } from "./media-message.mjs"
import { toolMedia } from "./media-tool.mjs"
import { timestamp, validId } from "./records.mjs"
import { publicRow } from "./workspace-gallery.mjs"

const fields = [
  "id",
  "serverId",
  "projectId",
  "workspaceId",
  "createdAt",
  "checkoutId",
  "origin",
  "agentSessionId",
  "harnessId",
  "harnessAccountId",
  "createdBy",
  "cwd"
]

function visible(session) {
  const { origin, ...rest } = session
  return (
    (!origin || origin === "codevisor") &&
    !session.archivedAt &&
    !session.isArchived &&
    !session.latestBotMessage &&
    publicRow(rest)
  )
}

export function sameMediaSession(expected, current) {
  return Boolean(
    expected &&
    current &&
    visible(expected) &&
    visible(current) &&
    fields.every((field) => current[field] === expected[field])
  )
}

function validPage(page, session, floor, before) {
  const older = before !== undefined
  if (
    !publicRow(page) ||
    page.hasNewer !== older ||
    !validHistory(page, session, floor, before ?? Infinity)
  )
    return false
  if (older && (page.session != null || page.conversation != null)) return false
  if (page.hasMore === true) {
    if (page.items[0].sequence <= 0 || page.nextBefore !== String(page.items[0].sequence))
      return false
  } else if (page.hasMore !== false || page.nextBefore !== undefined) return false
  if (page.nextAfter !== undefined && page.nextAfter !== "after:" + page.items.at(-1).sequence)
    return false
  const ids = new Set()
  for (const item of page.items) {
    if (typeof item.id !== "string" || !item.id || ids.has(item.id)) return false
    ids.add(item.id)
  }
  return true
}

function matchingMirror(page) {
  return (
    Array.isArray(page.conversation) &&
    page.conversation.length === page.items.length &&
    page.items.every(
      ({ id, role }, index) =>
        page.conversation[index]?.id === id && page.conversation[index].role === role
    )
  )
}

async function authorized(source, page, index, get) {
  const item = page.items[index]
  if (
    item.isGenerating !== false ||
    !Number.isSafeInteger(item.revision) ||
    item.revision < 0 ||
    !timestamp(item.createdAt)
  )
    return false
  const copy = page.conversation?.[index]
  if (page.session && !publicSnapshot(page, index)) return false
  if (source.source === "message") return messageMedia(item, source, copy)
  if (
    source.source !== "tool" ||
    item.role !== "assistant" ||
    !item.hasDetails ||
    !validId(source.sessionId) ||
    [".", ".."].includes(item.id)
  )
    return false
  const path =
    "sessions/" +
    source.sessionId +
    "/transcript/" +
    encodeURIComponent(item.id) +
    "/details?after=latest"
  const details = await get(path)
  return toolMedia(item, source, details, page.eventCursor, copy)
}

export async function locateMedia(session, sources, get, previous) {
  const found = new Map()
  if (!session || !validId(session.id) || !visible(session)) return found
  const path = "sessions/" + session.id
  let page = await get(path)
  if (
    !validPage(page, session.id, previous?.cursor ?? 0) ||
    !matchingMirror(page) ||
    !sameMediaSession(session, page.session)
  )
    return found
  const cursor = page.eventCursor
  const pending = new Set(sources)
  let before
  for (let n = 0; n <= 16; n++) {
    for (const source of pending) {
      const index = page.items.findIndex((row) => row.id === source.itemId)
      if (index < 0) continue
      pending.delete(source)
      const { revision, sequence, createdAt } = page.items[index]
      if (
        previous &&
        (sequence !== previous.sequence ||
          revision !== previous.revision ||
          createdAt !== previous.createdAt)
      )
        continue
      if (await authorized(source, page, index, get).catch(() => false))
        found.set(source, { cursor, before, revision, sequence, createdAt })
    }
    if (!pending.size || !page.hasMore || n === 16 || (previous && before)) break
    before = previous?.before ?? page.nextBefore
    if (!/^[1-9]\d{0,15}$/.test(before) || Number(before) > page.items[0].sequence) break
    page = await get(path + "/transcript?limit=64&before=" + before)
    if (!validPage(page, session.id, cursor, Number(before)) || page.eventCursor !== cursor)
      return new Map()
  }
  return found
}
