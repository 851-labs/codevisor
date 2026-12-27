import { validId } from "./records.mjs"

const byteLimit = 1024 * 1024
const frameLimit = 512
const eventStream = /^text\/event-stream(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i
const timestampLimit = 64
const timestamp =
  /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

export async function restoreEvidence(response, from, through, workspace) {
  try {
    const reader = response.body.getReader()
    try {
      if (!freshStream(response)) return "unknown"
      if (!validWindow(from, through)) return "unknown"

      const { id, serverId, projectId, createdAt } = workspace
      const target = { id, serverId, projectId, createdAt }
      if (!validIdentity(target)) return "unknown"

      return await replay(reader, from, through, target)
    } finally {
      await cancel(reader)
    }
  } catch {
    return "unknown"
  }
}

async function cancel(reader) {
  try {
    await reader.cancel()
  } finally {
    reader.releaseLock()
  }
}

function freshStream(response) {
  return (
    response.status === 200 &&
    response.redirected === false &&
    response.bodyUsed === false &&
    !response.headers.has("content-range") &&
    eventStream.test(response.headers.get("content-type"))
  )
}

function validWindow(from, through) {
  return Number.isSafeInteger(from) && from >= 0 && Number.isSafeInteger(through) && through > from
}

function validIdentity(row) {
  return (
    validId(row?.id) && validId(row.serverId) && validId(row.projectId) && validTime(row.createdAt)
  )
}

function validTime(value) {
  if (typeof value !== "string" || value.length > timestampLimit) return false
  const date = timestamp.exec(value)?.[1]
  if (!date || !Number.isFinite(Date.parse(value))) return false
  return new Date(date).toISOString().startsWith(date)
}

function ensure(condition) {
  if (!condition) throw new Error("Invalid restore evidence")
}

async function replay(reader, from, through, target) {
  let cursor = from
  let confirmed = false
  for await (const event of syncEvents(reader)) {
    if (event.kind === "snapshot_required") return "unknown"
    if (event.kind === "keepalive") {
      verifyKeepalive(event, cursor)
      continue
    }

    verifyLink(event, cursor, through, target.serverId)
    cursor = event.id
    const update = workspaceUpdate(event, target)
    if (update === "incomplete") return "incomplete"
    if (update === "restored") confirmed = true
    if (cursor === through) return confirmed ? "complete" : "unknown"
  }
  return "unknown"
}

function verifyKeepalive(event, cursor) {
  ensure(event.id === cursor)
  ensure(event.serverId === "")
  ensure(event.subjectId === "")
  ensure(event.previousEventId === undefined)
  ensure(event.globalEventId === undefined)
  ensure(event.subjectRevision === undefined)
  ensure(record(event.payload))
  ensure(Object.keys(event.payload).length === 0)
}

function verifyLink(event, cursor, through, serverId) {
  ensure(event.previousEventId === cursor)
  ensure(event.id > cursor)
  ensure(event.id <= through)
  if (event.globalEventId !== undefined) ensure(event.globalEventId === event.id)
  ensure(event.serverId === serverId)
  ensure(typeof event.subjectId === "string")
  ensure(event.subjectId.length > 0)
  if (event.subjectRevision !== undefined) {
    ensure(Number.isSafeInteger(event.subjectRevision))
    ensure(event.subjectRevision > 0)
  }
}

function workspaceUpdate({ kind, subjectId, payload, id }, target) {
  if (kind === "navigation.changed") return verifyDelta(payload, id, target)
  if (kind === "workspace.deleted") return verifyDeletion(subjectId, payload, target.id)
  if (kind === "project.deleted") return verifyDeletion(subjectId, payload, target.projectId)
  if (kind !== "workspace.updated") {
    ensure(unrelatedKinds.has(kind))
    return
  }

  ensure(validIdentity(payload))
  ensure(payload.id === subjectId)
  ensure(typeof payload.isArchived === "boolean")
  if (payload.archiveRestoreIncomplete !== undefined)
    ensure(typeof payload.archiveRestoreIncomplete === "boolean")
  if (!sameId(subjectId, target.id)) return

  verifyRestored(payload, target)
  return payload.archiveRestoreIncomplete === true ? "incomplete" : "restored"
}

function verifyRestored(row, target) {
  ensure(row.id === target.id)
  ensure(row.serverId === target.serverId)
  ensure(row.projectId === target.projectId)
  ensure(row.createdAt === target.createdAt)
  ensure(row.isArchived === false)
  ensure(row.archivedAt == null)
  ensure(row.deletedAt == null)
}

function sameId(value, id) {
  return value.toLowerCase() === id.toLowerCase()
}

function verifyDeletion(subjectId, payload, id) {
  ensure(payload?.id === subjectId)
  ensure(!sameId(subjectId, id))
}

const deletionTables = new Set([
  "projects",
  "sessions",
  "workspaces",
  "workspace_panes",
  "checkouts"
])

function verifyDelta(delta, id, target) {
  ensure(delta?.eventCursor === id)
  for (const key of ["projects", "sessions", "workspaces", "panes", "checkouts", "deleted"])
    ensure(Array.isArray(delta[key]))

  for (const row of delta.deleted) {
    ensure(deletionTables.has(row?.table))
    ensure(validId(row.id))
    if (row.table === "workspaces") ensure(!sameId(row.id, target.id))
    if (row.table === "projects") ensure(!sameId(row.id, target.projectId))
  }

  let found = false
  for (const row of delta.workspaces) {
    ensure(validId(row?.id))
    if (!sameId(row.id, target.id)) continue
    ensure(!found)
    verifyRestored(row, target)
    ensure(row.archiveRestoreIncomplete === undefined)
    found = true
  }
}

async function* boundedChunks(reader) {
  let remaining = byteLimit
  while (remaining > 0) {
    const { value, done } = await reader.read()
    if (done) return
    ensure(value instanceof Uint8Array)
    ensure(value.byteLength > 0)

    const chunk = value.subarray(0, remaining)
    remaining -= chunk.byteLength
    yield chunk
  }
}

async function* syncEvents(reader) {
  const lines = streamLines()
  let frames = frameLimit
  let frame
  for await (const chunk of boundedChunks(reader)) {
    for (const line of lines(chunk)) {
      if (line.startsWith(":")) continue
      if (line !== "") {
        frame ??= { data: [] }
        readField(frame, line)
        continue
      }
      if (!frame) continue
      yield parseEvent(frame)
      if (--frames === 0) return
      frame = undefined
    }
  }
}

const cr = 13
const lf = 10

function streamLines() {
  const decoder = new TextDecoder("utf-8", { fatal: true })
  const buffer = new Uint8Array(byteLimit)
  let size = 0
  let afterCR = false
  return function* lines(chunk) {
    for (const byte of chunk) {
      const continuation = afterCR && byte === lf
      afterCR = byte === cr
      if (continuation) continue
      buffer[size++] = byte
      if (byte !== lf && byte !== cr) continue

      const line = decoder.decode(buffer.subarray(0, size), { stream: true })
      size = 0
      yield line.slice(0, -1)
    }
  }
}

function readField(frame, line) {
  const colon = line.indexOf(":")
  ensure(colon > 0)
  const field = line.slice(0, colon)
  const value = line.slice(colon + 1).replace(/^ /, "")
  if (field === "data") {
    frame.data.push(value)
    return
  }

  ensure(field === "id" || field === "event")
  ensure(!Object.hasOwn(frame, field))
  frame[field] = value
}

function parseEvent(frame) {
  const source = frame.data.join("\n")
  const event = JSON.parse(source)
  ensure(record(event))
  ensure(matchesEncoding(source, event))
  ensure(Number.isSafeInteger(event.id))
  ensure(frame.id === String(event.id))
  ensure(typeof event.kind === "string")
  ensure(frame.event === event.kind)
  ensure(validTime(event.createdAt))
  ensure(Object.hasOwn(event, "payload"))
  ensure(event.archiveRestoreIncomplete === undefined)
  return event
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function matchesEncoding(source, event) {
  const encoded = JSON.stringify(event)
  if (source === encoded) return true
  return source.replaceAll(/\s+/g, "") === encoded.replaceAll(/\s+/g, "")
}

const unrelatedKinds = new Set([
  "project.created",
  "project.updated",
  "project.setup",
  "firstRun.updated",
  "worktree.created",
  "worktree.setup",
  "sandbox.setup",
  "workspace.pane.updated",
  "workspace.pane.deleted",
  "session.created",
  "session.updated",
  "session.attention.updated",
  "session.archived",
  "session.unarchived",
  "session.deleted",
  "session.output",
  "session.queue.updated",
  "session.error",
  "session.authRequired",
  "harness.auth.updated",
  "harness.account.updated",
  "harness.authFlow.updated",
  "harness.lifecycle.updated",
  "harness.notice",
  "session.updateGate.updated",
  "session.autoResume.updated",
  "terminal.output",
  "terminal.exit",
  "update.changed",
  "server.features.updated",
  "restart.drain.updated",
  "update.run.updated",
  "mcp.updated",
  "plugin.subscriptions.updated",
  "bot.updated",
  "bot.message",
  "thread.message",
  "sync.changed"
])
