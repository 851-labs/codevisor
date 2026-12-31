import { isDeepStrictEqual } from "node:util"

import { editedBody, priorEcho, promptEcho, recordedPrompt } from "./delivery-echo.mjs"
import { checkoutIdentity, promptDestination as destination } from "./delivery-rules.mjs"
import { following, queueLimit } from "./prompt-queue.mjs"
import { sameAttachments } from "./upload-rules.mjs"

export function sameOwner(entry, route, page) {
  return receiptOwner(route, page)(entry)
}

const unavailable = () => false

export function receiptOwner(route, page) {
  const session = page?.session
  if (!session || session.checkoutId !== route.checkout || session.cwd !== route.root)
    return unavailable
  const fields = ["id", "serverId", "projectId", "workspaceId", "createdAt"]
  if (fields.some((key) => session[key] !== route[key])) return unavailable
  try {
    const checkout = checkoutIdentity(route.root, route)
    return (entry) =>
      isDeepStrictEqual(entry.owner, route) && isDeepStrictEqual(entry.checkout, checkout)
  } catch {
    return unavailable
  }
}

function sameAgent(entry, session) {
  const sent = entry.atSend
  return (
    sent &&
    sent.agent === session.agentSessionId &&
    sent.account === session.harnessAccountId &&
    sent.harness === session.harnessId
  )
}

export class QueuedDeliveries {
  #sessions = new Map()

  pending(route) {
    return [...(this.#sessions.get(route.id)?.pending.values() ?? [])]
  }

  tracks(entry) {
    return this.#sessions.get(entry.route.id)?.pending.get(entry.ticket) === entry
  }

  canAdd(route) {
    return (this.#sessions.get(route.id)?.pending.size ?? 0) < queueLimit
  }

  admit(entry, result) {
    const key = entry.route.id
    let book = this.#sessions.get(key)
    if (!book) {
      book = { pending: new Map(), settled: new Map() }
      this.#sessions.set(key, book)
    }
    entry.observed = true
    entry.accepted = result
    entry.queue = undefined
    book.pending.set(entry.ticket, entry)
  }

  #match(route, row, page) {
    const entry = this.#sessions.get(route.id)?.pending.get(row.id)
    if (entry?.route !== route || !sameOwner(entry, route, page) || !sameAgent(entry, page.session))
      return undefined
    if (entry.body.text !== row.text || !sameAttachments(entry.body.attachments, row.attachments))
      return undefined
    return entry
  }

  owns(route, row, page) {
    return !!this.#match(route, row, page)
  }

  changed(route, plan, result, page) {
    const entry = this.#match(route, plan.row, page)
    if (!entry) return false
    if (plan.action === "delete") this.settle(entry, "removed")
    if (plan.action === "now" && result.delivered === "steered") entry.accepted = "steered"
    if (plan.action === "edit") {
      const updated = { ...entry.body, text: plan.body.text }
      if (result.attachments?.length) updated.attachments = structuredClone(result.attachments)
      else delete updated.attachments
      entry.body = Object.freeze(updated)
      return true
    }
    return false
  }

  settle(entry, result) {
    const book = this.#sessions.get(entry.route.id)
    if (book?.pending.get(entry.ticket) !== entry) return
    book.pending.delete(entry.ticket)
    const { ticket, owner, checkout } = entry
    book.settled.set(ticket, { ticket, owner, checkout, result })
    if (book.settled.size > queueLimit) book.settled.delete(book.settled.keys().next().value)
  }

  receipts(route, page) {
    const book = this.#sessions.get(route.id)
    if (!book) return []
    const matches = receiptOwner(route, page)
    const receipts = []
    for (const items of [book.settled, book.pending]) {
      for (const entry of items.values()) {
        if (matches(entry))
          receipts.push({
            ticket: entry.ticket,
            result: entry.result ?? entry.accepted
          })
      }
    }
    return receipts
  }
}

export function receiptReader(route, page, queue, older, verify) {
  const history = new Map()
  let current
  const lookup = (before) => {
    if (!history.has(before)) history.set(before, older(before))
    return history.get(before)
  }

  return async (entry) => {
    const status = promptEcho(entry, page, queue)
    if (
      (status === "queued" || status === "conflict") &&
      entry.turn &&
      queue &&
      sameAgent(entry, page.session)
    ) {
      const posted = queue.find((row) => row.id === entry.ticket)
      if (posted) {
        if (posted.steered && entry.body.delivery !== "steer" && !entry.accepted) return {}
        if (status === "conflict") {
          if (
            !["queued", "steered"].includes(entry.accepted) ||
            page.eventCursor <= entry.atSend.cursor
          )
            return {}
          const body = editedBody(entry, posted)
          if (!body || promptEcho({ ...entry, body }, page, queue) !== "queued") return {}
        }
        return { pending: posted.steered ? "steered" : "queued" }
      }
    }
    if (status === "conflict") {
      if (
        Array.isArray(page.promptQueue) &&
        !page.promptQueue.some((row) => row?.id === entry.ticket) &&
        !queue?.some((row) => row?.id === entry.ticket) &&
        recordedPrompt(entry, page) === "edited"
      )
        return { status: "edited" }
      return {}
    }
    if (status !== "missing") return { status }
    if (older) {
      const record = await priorEcho(entry, page, lookup)
      if (record.status !== "missing") return record
    }
    if (mayHaveWithdrawn(entry, page)) {
      current ??= verify(route).catch(() => undefined)
      const fresh = await current
      if (
        fresh &&
        Array.isArray(fresh.queue) &&
        !fresh.queue.length &&
        isDeepStrictEqual(fresh.page, page) &&
        destination(route, fresh.navigation, page)
      )
        return { status: "withdrawn" }
    }
    return {}
  }
}

function mayHaveWithdrawn(entry, page) {
  if (!entry.turn || following(page)) return false
  if (entry.accepted !== "queued" && !(entry.accepted === "steered" && entry.observed)) return false
  if (!sameAgent(entry, page.session) || page.eventCursor <= entry.atSend.cursor) return false
  return page.items.some(
    (item) =>
      item.id === entry.tail?.id &&
      item.sequence === entry.tail.sequence &&
      item.turnId === entry.atSend.turn
  )
}
