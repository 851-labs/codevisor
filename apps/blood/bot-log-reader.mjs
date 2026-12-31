import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { activityTarget, detailKey, readActivity } from "./activity.mjs"
import { completeBotBodies } from "./bot-log-body.mjs"
import { botLogRows, safeText } from "./bot-log-rows.mjs"
import { projectBots, verifyBot } from "./bot-roster.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { validHistory } from "./delivery-echo.mjs"
import { unrestricted } from "./provisional-answer.mjs"
import { developerEnabled } from "./settings-developer.mjs"

const pattern =
  /^(@bot-log:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?::(before:[1-9][0-9]{0,15}|work:[a-zA-Z0-9_:-]{1,361}))?$/
const maxLogBytes = 512 * 1024
const maxLogs = 128

export function botLogRoute(route) {
  if (typeof route !== "string" || !route.startsWith("@bot-log:")) return undefined
  const match = pattern.exec(route)
  if (!match) return undefined
  const [, id, suffix] = match
  if (!suffix) return { id }
  if (suffix.startsWith("before:")) {
    const before = Number(suffix.slice(7))
    if (!Number.isSafeInteger(before)) return undefined
    return { id, before }
  }
  try {
    return { id, work: suffix, target: activityTarget(suffix) }
  } catch {
    return undefined
  }
}

function ensure(value) {
  if (!value) throw new Error("Bot transcript unavailable")
}

function publicSession(snapshot, owner) {
  const { origin, latestBotMessage: _preview, ...row } = snapshot
  ensure(origin === "codevisor" && publicSource(row) && unrestricted(row))
  ensure(
    row.id === owner.session &&
      row.createdAt === owner.sessionCreated &&
      row.workspaceId === owner.workspace &&
      row.projectId === owner.project &&
      row.serverId === owner.server
  )
  ensure(!row.isArchived && row.archivedAt == null)
  const { harnessId, harnessAccountId, agentSessionId, checkoutId, cwd } = row
  return { harnessId, harnessAccountId, agentSessionId, checkoutId, cwd }
}

function checkPage(view, page, before, limit) {
  ensure(page?.hasNewer === !!before && publicSource(page) && unrestricted(page))
  ensure(Array.isArray(page.items) && page.items.length <= limit)
  ensure(typeof page.hasMore === "boolean")
  if (before) ensure(page.session === undefined && page.conversation === undefined)
  if (page.items.length)
    ensure(validHistory(page, view.owner.session, view.cursor, before ?? Infinity))
  else ensure(!before && !page.hasMore)
  ensure(Number.isSafeInteger(page.eventCursor) && page.eventCursor >= view.cursor)
  if (page.hasMore)
    ensure(page.items[0].sequence > 0 && String(page.items[0].sequence) === page.nextBefore)
  const seen = new Set()
  for (const item of page.items) {
    ensure(typeof item.id === "string" && item.id.length > 0 && !seen.has(item.id))
    ensure(item.sequence >= 0 && typeof item.isGenerating === "boolean")
    seen.add(item.id)
  }
}

function identity(item) {
  const { id, sequence, createdAt, role, revision, messageId } = item
  return { id, sequence, createdAt, role, revision, messageId }
}

function display(view, page, before) {
  const rows = botLogRows(view.owner, page)
  const visible = []
  let remaining = maxLogBytes
  let next = page.hasMore ? page.nextBefore : ""
  for (const row of rows.toReversed()) {
    const count = Buffer.byteLength(JSON.stringify(row))
    if (count > remaining) {
      ensure(visible.length)
      next = String(visible.at(-1).position)
      break
    }
    visible.push(row)
    remaining -= count
  }
  if (next) ensure(Number(next) > 0 && (!before || Number(next) < before))
  const log = {
    before: next,
    first: next ? Number(next) : (page.items[0]?.sequence ?? 0),
    rows: visible.toReversed(),
    through: page.items.at(-1)?.sequence ?? 0
  }
  return log
}

function activityData(page, cursor) {
  ensure(page?.eventCursor === cursor && publicSource(page) && unrestricted(page))
  ensure(Array.isArray(page.entries))
  const entries = []
  for (const entry of page.entries) {
    const payload = entry?.payload
    if (!payload || !publicSource(entry) || !unrestricted(entry)) continue
    const { detailResource, rawInput: _rawInput, rawOutput: _rawOutput, ...fields } = payload
    if (!publicSource(fields, "assistant") || !unrestricted(fields)) continue
    if (detailResource != null && (!publicSource(detailResource) || !unrestricted(detailResource)))
      continue
    if (fields.sessionUpdate === "agent_message_patch") {
      if (typeof fields.text === "string" && safeText(fields.text)) entries.push(entry)
      continue
    }
    if (fields.sessionUpdate !== "tool_call" || fields.isSnapshot !== true) continue
    if (
      entry.key !== "tool:" + fields.toolCallId ||
      fields.statePosition !== entry.position ||
      fields.stateRevision !== entry.revision ||
      entry.revision > cursor
    )
      continue
    if (typeof fields.title !== "string" || !safeText(fields.title)) continue
    if (
      Array.isArray(fields.content) &&
      fields.content.some(
        (part) => typeof part?.content?.text === "string" && !safeText(part.content.text)
      )
    )
      delete fields.content
    entries.push({
      ...entry,
      payload: { ...fields, ...(detailResource ? { detailResource } : {}) }
    })
  }
  return { ...page, entries }
}

function remember(view, page, log) {
  if (log.before) view.cursors.add(Number(log.before))
  for (const item of page.items) {
    const key = detailKey(item)
    if (!key || !log.rows.some((row) => row.detail === key && row.item === item.id)) continue
    view.turns.set(item.id, identity(item))
  }
  if (view.turns.size > 1024) {
    for (const key of view.turns.keys()) {
      view.turns.delete(key)
      if (view.turns.size <= 896) break
    }
  }
  if (view.cursors.size > 256) view.cursors.delete(view.cursors.values().next().value)
}

export function botLogReader(machine, bots, get) {
  const logs = new Map()
  const queue = new Map()

  async function info(route) {
    const id = route.slice("info:bot:".length)
    const home = bots.idleHome(id)
    const result = await bots.panel(route)
    if (!result?.details || !home || home.page || home.expected.state !== "active") return result
    if (!(await developerEnabled(get).catch(() => false)) || bots.idleHome(id) !== home)
      return result
    const owner = home.expected
    let view = logs.get(id)
    if (!isDeepStrictEqual(owner, view?.owner)) {
      const key = "@bot-log:" + randomUUID()
      view = { key, owner, cursor: 0, nav: 0, turns: new Map(), cursors: new Set() }
      logs.set(id, view)
      if (logs.size > maxLogs) logs.delete(logs.keys().next().value)
    }
    result.details.transcript = view.key
    return result
  }

  function current(view) {
    const { owner } = view
    ensure(logs.get(owner.id) === view)
    verifyBot(owner, bots.owner(owner.id))
  }

  async function verify(view) {
    current(view)
    const [enabled, listing, roster] = await Promise.all([
      developerEnabled(get),
      get("navigation"),
      get("bots")
    ])
    current(view)
    ensure(enabled && Number.isSafeInteger(listing?.eventCursor) && listing.eventCursor >= view.nav)
    const owner = view.owner
    verifyBot(owner, projectBots(machine, listing, roster).routes.get(owner.id))
    const session = listing.sessions.find((row) => row.id === owner.session)
    const snapshot = publicSession(session, owner)
    view.nav = listing.eventCursor
    return snapshot
  }

  async function source(view, path, actor) {
    const page = await get(path)
    const currentActor = publicSession(page.session, view.owner)
    ensure(isDeepStrictEqual(currentActor, actor))
    checkPage(view, page, undefined, 8)
    return page
  }

  async function work(view, path, tail, command) {
    const { target, work: key } = command
    const original = view.turns.get(target.id)
    ensure(original && target.chat === view.owner.session && target.revision === original.revision)
    const item = tail.items.find((row) => row.id === target.id)
    let page = tail
    if (!item) {
      const before = original.sequence + 1
      ensure(before <= tail.items[0]?.sequence)
      page = await get(path + "/transcript?limit=1&before=" + before)
      checkPage(view, page, before, 1)
      ensure(page.eventCursor === tail.eventCursor)
    }
    const row = page.items.find((entry) => entry.id === original.id)
    ensure(row && isDeepStrictEqual(identity(row), original))
    const detail = detailKey(row)
    const completed = await completeBotBodies(get, view.owner, page, original.id)
    ensure(detail && botLogRows(view.owner, completed).some((line) => line.detail === detail))
    const reply = { ok: true, route: view.owner.session, lines: [{ user: false, detail }] }
    const result = await readActivity(key, reply, async (request) =>
      activityData(await get(request), tail.eventCursor)
    )
    ensure(result.ok && Buffer.byteLength(JSON.stringify(result)) <= maxLogBytes)
    if (result.output !== undefined) ensure(safeText(result.output))
    for (const step of result.steps ?? []) {
      ensure(safeText(step.text) && (step.labels ?? []).every((label) => safeText(label.text)))
    }
    return result
  }

  async function load(route, view, command) {
    const actor = await verify(view)
    const path = "sessions/" + view.owner.session
    const tail = await source(view, path, actor)
    const cursor = tail.eventCursor
    const { before } = command
    let page = tail
    let expanded = false
    let result
    if (command.work) result = await work(view, path, tail, command)
    else {
      if (before) {
        ensure(view.cursors.has(before))
        page = await get(path + "/transcript?limit=16&before=" + before)
        checkPage(view, page, before, 16)
        ensure(page.eventCursor === cursor)
      }
      const completed = await completeBotBodies(get, view.owner, page)
      expanded = completed !== page
      result = { ok: true, log: display(view, completed, before) }
    }
    const finalActor = await verify(view)
    ensure(isDeepStrictEqual(finalActor, actor))
    if (expanded || command.work || before) {
      const latest = await source(view, path, actor)
      ensure(latest.eventCursor === cursor && isDeepStrictEqual(latest.items, tail.items))
    }
    current(view)
    if (result.log) remember(view, page, result.log)
    view.cursor = cursor
    return { ...result, route, cursor }
  }

  function poll(route) {
    const command = botLogRoute(route)
    ensure(command)
    const view = [...logs.values()].find((entry) => entry.key === command.id)
    ensure(view)
    current(view)
    const prior = queue.get(view)
    const pending = { route, ok: true, waiting: true }
    if (prior) {
      if (!prior.reply) return pending
      queue.delete(view)
      if (prior.reply.route === route) return prior.reply
    }
    if (queue.size >= 8) {
      const done = [...queue].find(([, entry]) => entry.reply)
      if (!done) return pending
      queue.delete(done[0])
    }
    const request = {}
    queue.set(view, request)
    load(route, view, command).then(
      (reply) => {
        request.reply = reply
      },
      () => {
        request.reply = { route, ok: false }
      }
    )
    return pending
  }

  return { info, poll }
}
