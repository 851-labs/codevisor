import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { detailKey } from "./activity.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { publicSnapshot, readablePreview, verifiedSession } from "./conversation.mjs"
import { validHistory } from "./delivery-echo.mjs"
import { unrestricted } from "./provisional-answer.mjs"
import { subagentDetails } from "./subagent-details.mjs"
import { subagentThread } from "./subagent-thread.mjs"

const maxTurns = 12
const maxPages = 8
const maxViews = 512
const maxRows = 256
const maxBytes = 384 * 1024

function check(value) {
  if (!value) throw new Error("Agent conversation changed")
}

function owner(route, page) {
  const { origin, ...session } = verifiedSession(route, page)
  check(origin === "codevisor" && publicSource(session) && unrestricted(session))
  check(!session.archivedAt && !session.isArchived && !session.latestBotMessage)
  check(publicSource(page) && unrestricted(page) && validHistory(page, route.id, 0, Infinity))
  const { agentSessionId, harnessId, harnessAccountId, checkoutId, cwd } = session
  return { route: { ...route }, agentSessionId, harnessId, harnessAccountId, checkoutId, cwd }
}

function available(page, index) {
  const item = page.items[index]
  return Boolean(
    detailKey(item) &&
    item.createdAt &&
    readablePreview(item) &&
    unrestricted(item) &&
    publicSnapshot(page, index)
  )
}

function position(item, entry) {
  const { id, createdAt, sequence, turnId } = item
  const { toolCallId, parentToolCallId } = entry.payload
  return { id, createdAt, sequence, turnId, toolCallId, parentToolCallId, position: entry.position }
}

function task(entry) {
  return entry.payload._meta?.codevisorSubagent?.taskId
}

function spawn(entry, item) {
  const { payload } = entry
  if (payload.kind !== "agent" || payload.parentToolCallId != null) return undefined
  let header = entry
  if (
    payload.rawInput === undefined &&
    payload.detailResource?.fields?.some((f) => f?.name === "rawInput")
  )
    header = { ...entry, payload: { ...payload, rawInput: {} } }
  return subagentThread([{ item, entries: [header] }], item.id, payload.toolCallId)
}

export function subagentViews(routes, read, inspect) {
  const views = new Map()
  const recent = new Map()
  const pending = new Map()

  function register(route, identity, item, entry, cursor) {
    const anchor = position(item, entry)
    const key = JSON.stringify([route.id, anchor])
    const known = recent.get(key)
    if (
      known &&
      known.route === route &&
      isDeepStrictEqual(known.identity, identity) &&
      (known.task == null || known.task === task(entry))
    ) {
      known.task = task(entry)
      known.cursor = Math.max(known.cursor, cursor)
      known.revision = Math.max(known.revision, item.revision)
      views.delete(known.address)
      views.set(known.address, known)
      return known.address
    }
    const address = "@subagent:" + randomUUID()
    const record = {
      key,
      address,
      route,
      identity,
      anchor,
      task: task(entry),
      revision: item.revision,
      cursor
    }
    views.set(address, record)
    recent.set(key, record)
    if (views.size > maxViews) {
      const oldest = views.values().next().value
      if (recent.get(oldest.key) === oldest) recent.delete(oldest.key)
      views.delete(oldest.address)
    }
    return address
  }

  function offers(route, page) {
    return (data, entry) => {
      try {
        const identity = owner(route, page)
        if (routes.get(route.id) !== route || data.eventCursor !== page.eventCursor)
          return undefined
        if (!publicSource(data) || !unrestricted(data) || entry.revision > data.eventCursor)
          return undefined
        const index = page.items.findIndex((item) => item.id === data.itemId)
        const item = page.items[index]
        if (!item || !available(page, index) || item.revision !== data.revision) return undefined
        const thread = spawn(entry, item)
        if (!thread) return undefined
        const title = thread.title.length <= 120 ? thread.title : "Agent"
        const agent = register(route, identity, item, entry, page.eventCursor)
        return { agent, title }
      } catch {
        return undefined
      }
    }
  }

  function current(view) {
    return (
      views.get(view.address) === view &&
      routes.get(view.route.id) === view.route &&
      recent.get(view.key) === view
    )
  }

  async function snapshot(view) {
    check(current(view))
    const detail = await inspect(view.route)
    check(current(view) && isDeepStrictEqual(view.identity, owner(view.route, detail)))
    check(detail.eventCursor >= view.cursor && detail.hasNewer !== true)
    return detail
  }

  async function project(view) {
    const detail = await snapshot(view)
    const cursor = detail.eventCursor
    const anchor = view.anchor
    const { items, truncated } = await loadTurns(view, detail, read)
    const turns = []
    let remaining = 12 * 1024 * 1024
    let requests = 64
    async function bounded(path) {
      check(current(view) && --requests >= 0)
      const response = await read(path)
      remaining -= Buffer.byteLength(JSON.stringify(response))
      check(remaining >= 0)
      return response
    }
    for (const item of items) {
      const entries = await subagentDetails(bounded, item, cursor)
      turns.push({ item, entries })
    }
    const start = turns.find((turn) => turn.item.id === anchor.id)
    const first = start?.entries.find((entry) => entry.position === anchor.position)
    check(first && isDeepStrictEqual(anchor, position(start.item, first)))
    check(start.item.revision >= view.revision && (view.task == null || view.task === task(first)))
    const thread = subagentThread(turns, anchor.id, anchor.toolCallId)
    check(thread)
    const latest = await snapshot(view)
    check(latest.eventCursor >= cursor && cursor >= view.cursor)
    for (const { item } of turns) {
      if (item.sequence < latest.items[0].sequence) continue
      const index = latest.items.findIndex((row) => row.sequence === item.sequence)
      check(index >= 0 && available(latest, index))
      const row = latest.items[index]
      check(
        row.id === item.id &&
          row.createdAt === item.createdAt &&
          row.turnId === item.turnId &&
          row.revision >= item.revision
      )
    }
    view.cursor = cursor
    view.revision = start.item.revision
    view.task = task(first)
    function nested(row) {
      const turn = turns.find((part) => part.item.id === row.item)
      const entry = turn?.entries.find((call) => call.payload.toolCallId === row.tool)
      check(entry && entry.payload.kind === "agent")
      return register(view.route, view.identity, turn.item, entry, cursor)
    }
    const agent = agentRows(thread, nested, truncated)
    return {
      route: view.address,
      ok: true,
      agent,
      cursor,
      following:
        latest.eventCursor > cursor ||
        thread.status === "in_progress" ||
        thread.status === "pending"
    }
  }

  function poll(route) {
    const view = views.get(route)
    check(view && current(view))
    const request = pending.get(view)
    const waiting = { route, ok: true, waiting: true }
    if (request) {
      if (!request.reply) return waiting
      pending.delete(view)
      const result = request.reply
      if (!result.ok || result.cursor >= view.cursor) return result
    }
    if (pending.size >= 4) {
      const done = [...pending].find(([, entry]) => entry.reply)
      if (!done) return waiting
      pending.delete(done[0])
    }
    const work = {}
    pending.set(view, work)
    project(view).then(
      (reply) => {
        work.reply = reply
      },
      () => {
        work.reply = { route, ok: false }
      }
    )
    return waiting
  }

  return { offers, poll }
}

async function loadTurns(view, detail, read) {
  const { route, anchor } = view
  const cursor = detail.eventCursor
  const rows = []
  const ids = new Set()
  let page = detail
  let truncated = false
  for (let n = 0; n <= maxPages; n++) {
    for (let i = page.items.length - 1; i >= 0; i--) {
      const item = page.items[i]
      check(!ids.has(item.id))
      ids.add(item.id)
      if (!available(page, i)) continue
      if (item.sequence === anchor.sequence) {
        check(
          item.id === anchor.id &&
            item.createdAt === anchor.createdAt &&
            item.turnId === anchor.turnId
        )
        check(item.revision >= view.revision)
        rows.push(item)
      } else if (view.task && rows.length < maxTurns - 1) rows.push(item)
      else if (view.task) truncated = true
    }
    if (rows.some((row) => row.id === anchor.id) && (!view.task || rows.length >= maxTurns - 1)) {
      truncated ||= Boolean(page.hasMore && view.task)
      break
    }
    if (!page.hasMore) break
    if (n === maxPages) {
      truncated = true
      break
    }
    let before = page.items[0].sequence
    if ((!view.task || rows.length >= maxTurns - 1) && before > anchor.sequence) {
      truncated ||= Boolean(view.task && before > anchor.sequence + 1)
      before = anchor.sequence + 1
    }
    check(Number.isSafeInteger(before) && before > 0)
    const older = await read("sessions/" + route.id + "/transcript?limit=16&before=" + before)
    check(
      validHistory(older, route.id, cursor, before) &&
        older.eventCursor === cursor &&
        older.items.length <= 16
    )
    check(
      older.hasNewer === true &&
        older.session === undefined &&
        older.conversation === undefined &&
        publicSource(older) &&
        unrestricted(older)
    )
    page = { ...older, session: detail.session }
  }
  check(rows.some((row) => row.id === anchor.id))
  return { items: rows.toReversed(), truncated }
}

function agentRows(thread, nested, truncated) {
  const rows = []
  let remaining = maxBytes
  for (let i = thread.rows.length - 1; i >= 0; i--) {
    const row = thread.rows[i]
    const result = { kind: row.kind, text: row.text }
    if (row.status) result.status = row.status
    if (row.kind === "agent") result.agent = nested(row)
    remaining -= Buffer.byteLength(JSON.stringify(result))
    if (remaining < 0 || rows.length >= maxRows) {
      truncated = true
      break
    }
    rows.push(result)
  }
  const title = thread.title.length <= 120 ? thread.title : "Agent"
  return { title, status: thread.status, truncated, rows: rows.toReversed() }
}
