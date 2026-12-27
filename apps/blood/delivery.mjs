import { randomUUID } from "node:crypto"
import { realpathSync, statSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"

import { accepted, destination } from "./delivery-rules.mjs"
import { validId } from "./records.mjs"

export function checkoutIdentity(path) {
  if (realpathSync.native(path) !== path) throw new Error("Checkout moved")
  const folder = statSync(path, { bigint: true })
  if (!folder.isDirectory()) throw new Error("Missing checkout")
  return [folder.dev, folder.ino, folder.birthtimeNs]
}

export function plainPrompt(text) {
  return (
    typeof text === "string" &&
    text.isWellFormed() &&
    text.trim() !== "" &&
    Buffer.byteLength(text) <= 8192 &&
    !/^\s*\/[\w-]+(?:\s|$)/u.test(text) &&
    !/<\/?codevisor-(?:quote|event)/i.test(text) &&
    !/\p{Cc}/u.test(text.replaceAll("\n", "").replaceAll("\t", ""))
  )
}

export function echoed(item, session, ticket) {
  return (
    item?.role === "user" &&
    item.messageId === ticket &&
    item.sessionId === session &&
    item.origin == null &&
    item.attribution == null &&
    item.sentByAgentId == null &&
    item.sentByAgentMachineId == null
  )
}

export function following(detail) {
  return (
    detail?.session?.sidebarState === "inProgress" ||
    detail?.items?.some((item) => item.isGenerating === true) ||
    (detail?.promptQueue?.length ?? 0) > 0
  )
}

function tail(page) {
  const item = page.items.at(-1)
  return item && { id: item.id, sequence: item.sequence, revision: item.revision }
}

function confirmed(items, entry) {
  const matches = items.filter((item) => item.messageId === entry.ticket)
  return (
    matches.length === 1 &&
    echoed(matches[0], entry.route.id, entry.ticket) &&
    matches[0].text === entry.body.text
  )
}

async function priorEcho(entry, detail, older) {
  const first = (entry.tail?.sequence ?? -1) + 1
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(detail.eventCursor)) return false
  let before = Number(detail.nextBefore)
  let cursor = detail.eventCursor
  for (let i = 0; i < 6 && Number.isSafeInteger(before) && before > first; i++) {
    const page = await older(before)
    if (
      !Number.isSafeInteger(page?.eventCursor) ||
      page.eventCursor < cursor ||
      !Array.isArray(page.items) ||
      !page.items.length ||
      page.items.length > 64
    )
      return false
    let previous = -1
    for (const item of page.items) {
      if (
        item?.sessionId !== entry.route.id ||
        !Number.isSafeInteger(item.sequence) ||
        item.sequence <= previous ||
        item.sequence >= before
      )
        return false
      previous = item.sequence
    }
    if (
      confirmed(
        page.items.filter((item) => item.sequence >= first),
        entry
      )
    )
      return true
    if (Number(page.nextBefore) !== page.items[0].sequence) break
    cursor = page.eventCursor
    before = page.items[0].sequence
  }
  return false
}

export class Delivery {
  #latest = new Map()
  #seen = new Map()
  #read
  #post

  constructor({ check, post }) {
    this.#read = check
    this.#post = post
  }

  async opening(route, ticket, text, checkout, verify) {
    if (this.#latest.has(route.id)) throw new Error("Chat already open")
    this.#latest.set(route.id, { route, ticket, checkout, verify })
    return this.submit({ session: route.id, ticket, text, retry: false })
  }

  async reconcile(route, page, older) {
    const entry = this.#latest.get(route.id)
    if (
      entry?.body &&
      !entry.working &&
      page.session?.id === route.id &&
      (confirmed(page.items, entry) || (await priorEcho(entry, page, older))) &&
      this.#latest.get(route.id) === entry
    ) {
      this.#seen.set(route.id, entry.ticket)
      this.#latest.delete(route.id)
    }
    return this.#seen.get(route.id)
  }

  offer(route, navigation, page) {
    const current = this.#latest.get(route.id)
    if (current?.working) return undefined
    if (current?.body && !confirmed(page.items, current)) return undefined
    if (current?.verify && !current.body && page.items?.length === 0) return current.ticket
    this.#latest.delete(route.id)
    const target = destination(route, navigation, page)
    if (!target) return undefined
    let checkout
    try {
      checkout = checkoutIdentity(route.root)
    } catch {
      return undefined
    }
    const ticket = randomUUID()
    this.#latest.set(route.id, { route, target, ticket, checkout, tail: tail(page) })
    return ticket
  }

  async submit(request) {
    const { session, text, ticket, retry } = request ?? {}
    const entry = this.#latest.get(session)
    if (!entry || !validId(session) || ticket !== entry.ticket || !plainPrompt(text))
      return "blocked"
    if (entry.working) return "pending"
    if (entry.body && entry.body.text !== text) return "blocked"
    if (entry.accepted) return "accepted"
    if (entry.body && retry !== true) return "unknown"
    if (!entry.body && retry !== false) return "blocked"
    entry.working = true
    try {
      const { navigation, page, queue } = await this.#read(entry.route)
      if (!Array.isArray(queue)) throw new Error("Missing queue")
      const items = page.items.filter((i) => echoed(i, session, ticket))
      const queued = queue.filter((q) => q?.id === ticket && q.sessionId === session)
      if (items.length || queued.length) {
        if (
          !entry.body ||
          items.length > 1 ||
          queued.length > 1 ||
          [...items, ...queued].some((i) => i.text !== text)
        )
          throw new Error("Message conflict")
        entry.accepted = true
        return "accepted"
      }
      if (entry.verify) entry.verify(navigation, page, queue)
      else if (!isDeepStrictEqual(entry.target, destination(entry.route, navigation, page)))
        throw new Error("Chat changed")
      if (
        queue.length ||
        !isDeepStrictEqual(entry.tail, tail(page)) ||
        !isDeepStrictEqual(entry.checkout, checkoutIdentity(entry.route.root)) ||
        this.#latest.get(session) !== entry
      )
        throw new Error("Chat changed")
      entry.body ??= Object.freeze({
        text,
        delivery: "queue",
        messageId: ticket,
        clientActionId: randomUUID()
      })
      const receipt = await this.#post(session, entry.body)
      if (!accepted(receipt, session, ticket)) return "unknown"
      entry.accepted = true
      return "accepted"
    } catch {
      return entry.body ? "unknown" : "blocked"
    } finally {
      entry.working = false
    }
  }
}
