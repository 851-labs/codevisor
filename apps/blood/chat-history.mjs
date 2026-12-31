import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { activityTarget } from "./activity.mjs"
import { answerBodies, transcriptFingerprint, visibleBodies } from "./answer-bodies.mjs"
import { parentPrompts, parentVisibility } from "./bot-parent-prompt.mjs"
import { completeResource, publicSource } from "./conversation-visibility.mjs"
import { conversation, publicSnapshot, verifiedSession } from "./conversation.mjs"
import { validHistory } from "./delivery-echo.mjs"
import { iosBuildRows } from "./ios-builds.mjs"
import { pluginSetupRows } from "./plugin-setup-cards.mjs"
import {
  quoteLine,
  quoteOffers,
  quoteSelections,
  serializeQuotes,
  verifySource
} from "./quote-source.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { validId } from "./records.mjs"

const pageSize = 16

export function historyRoute(route) {
  if (!route.startsWith("history:")) return undefined
  const [, id, before, ...extra] = route.split(":")
  if (extra.length || !validId(id) || !/^[1-9]\d{0,15}$/.test(before)) return undefined
  if (!Number.isSafeInteger(Number(before))) return undefined
  return { id, before }
}

function changed() {
  return new Error("Earlier messages are no longer available")
}

function canonicalItem(id) {
  return isMessageUuid(id) ? id.toLowerCase() : id
}

function validWindow(id, page, cursor, before) {
  if (!validHistory(page, id, cursor, before ?? Infinity)) return false
  if (!publicSource(page) || page.hasNewer !== (before !== undefined)) return false
  if (page.items.length > pageSize) return false
  if (page.nextAfter !== "after:" + page.items.at(-1).sequence) return false
  if (page.hasMore === true) {
    if (page.items[0].sequence <= 0 || page.nextBefore !== String(page.items[0].sequence))
      return false
  } else if (page.hasMore !== false || page.nextBefore !== undefined) return false
  const ids = new Set()
  for (const row of page.items) {
    if (typeof row.id !== "string" || !row.id.trim() || row.id.length > 8192) return false
    const key = canonicalItem(row.id)
    if (ids.has(key) || typeof row.isGenerating !== "boolean") return false
    ids.add(key)
  }
  return true
}

function agreesWithTail(route, item, detail) {
  if (item.sequence < detail.items[0].sequence) return true
  const index = detail.items.findIndex((entry) => entry.sequence === item.sequence)
  if (index < 0 || !isDeepStrictEqual(detail.items[index], item)) return false
  return parentVisibility(route, detail, index) ?? publicSnapshot(detail, index)
}

function owner(expected, page) {
  const session = verifiedSession(expected, page)
  if (session.archivedAt || session.isArchived || session.isBot || session.latestBotMessage != null)
    throw changed()
  return {
    route: { ...expected },
    agent: session.agentSessionId,
    harness: session.harnessId,
    account: session.harnessAccountId,
    checkout: session.checkoutId,
    folder: session.cwd
  }
}

function sameItem(known, item) {
  return known.id === item.id && known.role === item.role && known.createdAt === item.createdAt
}

function matches(state, identity, page, retained = 0) {
  if (!state || !isDeepStrictEqual(state.owner, identity)) return false
  if (retained && !page.hasMore && state.first < page.items[0].sequence) return false
  let overlap = false
  for (const [i, item] of page.items.entries()) {
    const known = state.items.get(item.sequence)
    if (!known) {
      if (state.first <= item.sequence && item.sequence < retained) return false
      continue
    }
    if (!sameItem(known, item)) return false
    if (
      item.sequence <= retained &&
      i &&
      known.previous !== undefined &&
      known.previous !== page.items[i - 1].sequence
    )
      return false
    if (
      item.sequence < retained &&
      (known.public !== publicSnapshot(page, i) ||
        known.parent !== parentVisibility(state.display, page, i) ||
        known.content !== transcriptFingerprint(item))
    )
      return false
    if (item.sequence >= state.tail && item.sequence >= retained) overlap = true
  }
  return overlap
}

function record(state, source, reply) {
  for (const item of source.items) {
    if (item.sequence < reply.history_first) continue
    const id = canonicalItem(item.id)
    if (state.ids.has(id) && state.ids.get(id) !== item.sequence) throw changed()
    const known = state.items.get(item.sequence)
    if (known && !sameItem(known, item)) throw changed()
  }
  let previous = state.items.get(reply.history_first)?.previous
  const offers = quoteOffers(source, reply)
  state.first = Math.min(state.first, reply.history_first)
  for (const [index, item] of source.items.entries()) {
    if (item.sequence < reply.history_first) continue
    state.ids.set(canonicalItem(item.id), item.sequence)
    state.items.set(item.sequence, {
      id: item.id,
      role: item.role,
      createdAt: item.createdAt,
      previous,
      quote: offers.get(item.sequence),
      public: publicSnapshot(source, index),
      parent: parentVisibility(state.display, source, index),
      content: transcriptFingerprint(item)
    })
    previous = item.sequence
    state.activity.delete(item.id)
  }
  const boundary = state.items.get(Number(reply.history_request))
  if (boundary) boundary.previous = previous
  for (const line of reply.lines) {
    if (!line.detail) continue
    const { id, revision } = activityTarget(line.detail)
    state.activity.set(id, { sequence: line.position, revision })
  }
  if (reply.before) state.cursors.add(reply.before)
  state.cursor = Math.max(state.cursor, source.eventCursor)
  reply.history_key = state.key
  reply.history_last = source.items.at(-1).sequence
}

export class ChatHistory {
  #read
  #inspect
  #sessions = new WeakMap()
  #recent = new Map()

  constructor(read, inspect) {
    this.#inspect = inspect
    this.#read = read
  }

  aheadOf(route, page) {
    const minimum = this.#sessions.get(route)?.cursor ?? 0
    return !Number.isSafeInteger(page.eventCursor) || page.eventCursor < minimum ? minimum : 0
  }

  eligible(route, page) {
    return validWindow(route.id, page, 0)
  }

  latest(route, page, reply, bodies, display = route) {
    if (this.aheadOf(route, page)) throw changed()
    if (reply.history_first === undefined) {
      this.#sessions.delete(route)
      return
    }
    const identity = owner(route, page)
    let state = this.#sessions.get(route)
    if (
      !isDeepStrictEqual(display.workspaceAgent, state?.display.workspaceAgent) ||
      !matches(state, identity, page, reply.history_first)
    ) {
      state = {
        key: randomUUID(),
        owner: identity,
        display,
        ids: new Map(),
        items: new Map(),
        first: reply.history_first,
        activity: new Map(),
        cursors: new Set(),
        cursor: page.eventCursor
      }
      this.#sessions.set(route, state)
    }
    record(state, page, reply)
    state.tail = reply.history_first
    this.#recent.delete(state.key)
    const visible = visibleBodies(bodies, reply.lines)
    if (visible.size) this.#recent.set(state.key, visible)
    if (this.#recent.size > 2) this.#recent.delete(this.#recent.keys().next().value)
  }

  #check(route, detail, state, cursor) {
    if (
      state !== this.#sessions.get(route) ||
      !validWindow(route.id, detail, 0) ||
      detail.eventCursor < Math.max(state.cursor, cursor) ||
      !matches(state, owner(route, detail), detail)
    )
      throw changed()
  }

  async #older(route, state, detail, limit, before, retry = true) {
    this.#check(route, detail, state, 0)
    const page = await this.#read(
      "sessions/" + route.id + "/transcript?limit=" + limit + "&before=" + before
    )
    if (
      !validWindow(route.id, page, Math.max(state.cursor, detail.eventCursor), before) ||
      page.items.length > limit ||
      page.session !== undefined ||
      page.conversation !== undefined
    )
      throw changed()
    state.cursor = Math.max(state.cursor, page.eventCursor)
    const current = await this.#inspect(route)
    this.#check(route, current, state, page.eventCursor)
    state.cursor = current.eventCursor
    if (current.eventCursor > page.eventCursor) {
      if (!retry) throw changed()
      return this.#older(route, state, current, limit, before, false)
    }
    const items = page.items.map((item) =>
      agreesWithTail(state.display, item, detail) && agreesWithTail(state.display, item, current)
        ? item
        : { ...item, hidden: true }
    )
    return { ...page, items, session: current.session }
  }

  async locate(route, detail, { historyKey, sequence, id }) {
    const state = this.#sessions.get(route)
    if (!state || state.key !== historyKey || state.ids.get(canonicalItem(id)) !== sequence)
      throw changed()
    this.#check(route, detail, state, 0)
    const known = state.items.get(sequence)
    if (known?.id !== id) throw changed()
    if (sequence >= detail.items[0].sequence) {
      const index = detail.items.findIndex((item) => item.sequence === sequence)
      const current = detail.items[index]
      if (!current || !sameItem(known, current)) throw changed()
      if (detail.conversation !== undefined) {
        if (
          !Array.isArray(detail.conversation) ||
          detail.items.length !== detail.conversation.length ||
          detail.conversation.filter((item) => item?.id === id).length !== 1
        )
          throw changed()
        return { ...detail, items: [current], conversation: [detail.conversation[index]] }
      }
      return { ...detail, items: [current] }
    }
    const page = await this.#older(route, state, detail, 1, sequence + 1)
    const item = page.items[0]
    if (item.sequence !== sequence || !sameItem(known, item)) throw changed()
    return page
  }

  async quoteText(route, detail, quotes) {
    const state = this.#sessions.get(route)
    const selections = quoteSelections(route, detail, state, quotes)
    const lines = new Map()
    for (const selection of selections) {
      if (lines.has(selection.known)) continue
      lines.set(selection.known, await this.#quoteLine(route, detail, selection))
    }
    this.#check(route, detail, state, 0)
    return serializeQuotes(state, selections, lines)
  }

  async #quoteLine(route, detail, { locator, known }) {
    const page = await this.locate(route, detail, locator)
    if (completeResource(page.items[0])) return quoteLine(route, page, known)

    verifySource(page, known)
    const bodies = await this.answers(route, page, async () => {
      const current = await this.locate(route, await this.#inspect(route), locator)
      verifySource(current, known)
      return current
    })
    return quoteLine(route, page, known, bodies)
  }

  async picture(expected, locator, routes) {
    const page = await this.#inspect(expected)
    if (!locator) return page
    const route = routes.get(expected.id)
    if (!isDeepStrictEqual(expected, route)) throw changed()
    return this.locate(route, page, locator)
  }

  async newestAnswers(route, page) {
    const state = this.#sessions.get(route)
    const recent =
      state && matches(state, owner(route, page), page) ? this.#recent.get(state.key) : undefined
    return this.answers(route, page, undefined, { recent })
  }

  async answers(route, page, confirm = () => this.#inspect(route), options) {
    verifiedSession(route, page)
    if (page.session.isArchived || page.session.archivedAt) throw changed()
    return answerBodies(page, this.#read, confirm, options)
  }

  async activity(route, detail, key) {
    const state = this.#sessions.get(route)
    if (!state) {
      const bodies = await this.answers(route, detail)
      return { source: detail, reply: conversation(route, detail, { bodies }) }
    }
    const { id, revision } = activityTarget(key)
    const ref = state.activity.get(id)
    if (!ref || ref.revision !== revision) throw changed()
    const locator = { historyKey: state.key, id, sequence: ref.sequence }
    const page = await this.locate(route, detail, locator)
    const bodies = await this.answers(route, page, async () =>
      this.locate(route, await this.#inspect(route), locator)
    )
    return { source: page, reply: conversation(route, page, { bodies }) }
  }

  async earlier(route, detail, before, display = route) {
    const state = this.#sessions.get(route)
    if (
      !state?.cursors.has(before) ||
      !isDeepStrictEqual(display.workspaceAgent, state.display.workspaceAgent)
    )
      throw changed()
    const load = (page) => this.#older(route, state, page, pageSize, Number(before))
    const source = await load(detail)
    const reload = async () => {
      if (state.cursor > detail.eventCursor) return load(await this.#inspect(route))
      return load(detail)
    }
    const bodies = await this.answers(route, source, reload, { earlier: true })
    const builds = await iosBuildRows(this.#read, source, route.id)
    if (source.eventCursor < state.cursor) throw changed()
    const parentPrompt = parentPrompts(display, source)
    const setups = pluginSetupRows(source, route.id, route.serverId)
    const view = conversation(route, source, {
      positions: true,
      bodies,
      parentPrompt,
      builds,
      setups
    })
    const reply = {
      route: route.id,
      ok: true,
      cursor: source.eventCursor,
      history_request: before,
      history_first: view.history_first,
      before: view.before,
      lines: view.lines
    }
    if (view.truncated) reply.truncated = true
    record(state, source, reply)
    return { source, reply }
  }
}
