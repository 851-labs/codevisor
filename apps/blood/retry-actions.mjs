import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { validReceipt } from "./delivery-echo.mjs"
import { checkoutIdentity } from "./delivery-rules.mjs"
import { promptSnapshot } from "./prompt-queue.mjs"
import { retryTurn } from "./retry-turn.mjs"

const failure = (reason) => ({ route: "@retry", ok: false, reason })

function visiblePrompt(reply, prompt) {
  const row = reply.lines.findLast((line) => line.user)
  if (!row || row.outgoing !== prompt.messageId.toLowerCase() || row.text !== prompt.text)
    return false
  const attachments = prompt.attachments ?? []
  if ((row.files?.length ?? 0) !== attachments.length) return false
  return attachments.every(
    (ref, i) => ref.fileId === row.files[i].id && ref.name === row.files[i].name
  )
}

function sameTarget(a, b) {
  return (
    a.turn.destination === b.turn.destination &&
    a.turn.revision === b.turn.revision &&
    isDeepStrictEqual(a.turn.prompt, b.turn.prompt) &&
    isDeepStrictEqual(a.checkout, b.checkout) &&
    isDeepStrictEqual(a.owner, b.owner)
  )
}

function bodyFor(prompt, clientId) {
  const { text, messageId, attachments } = prompt
  const body = { text, messageId: messageId.toLowerCase(), clientId, clientActionId: randomUUID() }
  if (attachments) body.attachments = attachments
  return body
}

export function retryActions({ routes, delivery, check, verify, write }) {
  const offered = new WeakMap()
  const pending = new WeakMap()
  const active = new Set()
  const clientId = randomUUID()

  function inspect(route, navigation, page, queue) {
    if (
      routes.get(route.id) !== route ||
      page.session?.lastTurnFailure !== "error" ||
      !delivery.mayRetry(route, page) ||
      promptSnapshot(page, queue)?.length !== 0
    )
      return undefined
    const turn = retryTurn(route, navigation, page)
    if (!turn) return undefined
    return {
      turn,
      owner: { ...route },
      checkout: checkoutIdentity(route.root, route),
      sequence: page.items.at(-1).sequence,
      navigation: navigation.eventCursor
    }
  }

  function offer(route, navigation, page, queue, reply, fields) {
    const previous = offered.get(route)
    offered.delete(route)
    if (
      active.has(route.id) ||
      fields.following ||
      fields.question ||
      fields.question_status ||
      fields.ticket ||
      fields.queue_ticket ||
      fields.proposal
    )
      return undefined
    let current
    try {
      current = inspect(route, navigation, page, queue)
    } catch {
      return undefined
    }
    if (!current || !visiblePrompt(reply, current.turn.prompt)) return undefined
    const attempt = pending.get(route)
    let state = "available"
    if (attempt) {
      const old = attempt.current
      if (current.turn.cursor < old.turn.cursor || current.navigation < old.navigation)
        return undefined
      if (old.turn.assistant === current.turn.assistant) {
        if (!sameTarget(old, current)) return undefined
        if (attempt.accepted) return { state: "waiting" }
        state = "uncertain"
      } else {
        if (current.turn.cursor === old.turn.cursor || current.sequence <= old.sequence)
          return undefined
        pending.delete(route)
      }
    }
    const unchanged = previous && isDeepStrictEqual(previous.current, current)
    const ticket = unchanged ? previous.ticket : randomUUID()
    offered.set(route, { ticket, current })
    if (state === "uncertain") return { state, ticket }
    return { state, ticket, detail: current.turn.detail }
  }

  function validate(route, current, page, { navigation, queue }) {
    verify(route, navigation, page)
    const fresh = inspect(route, navigation, page, queue)
    if (
      !fresh ||
      fresh.navigation < current.navigation ||
      fresh.turn.cursor !== current.turn.cursor ||
      !sameTarget(current, fresh)
    )
      throw new Error("Retry target changed")
    current.navigation = fresh.navigation
  }

  async function apply(request) {
    const id = request?.session
    const route = routes.get(id)
    const entry = offered.get(route)
    if (
      !entry ||
      active.has(id) ||
      request.ticket !== entry.ticket ||
      Object.keys(request).length !== 2
    )
      return failure("changed")
    offered.delete(route)
    active.add(id)
    const { current, ticket } = entry
    let attempt
    try {
      const snapshot = await check(route)
      validate(route, current, snapshot.page, snapshot)
      const before = pending.get(route)
      if (before && (before.accepted || !sameTarget(before.current, current)))
        return failure("changed")
      const body = before?.body ?? bodyFor(current.turn.prompt, clientId)
      const response = await write("POST", "sessions/" + id + "/prompt", body, (page, fresh) => {
        validate(route, current, page, fresh)
        attempt = { current, body, accepted: false }
        pending.set(route, attempt)
      })
      if (
        !attempt ||
        routes.get(id) !== route ||
        !validReceipt(response, { route, ticket: body.messageId, body }) ||
        (response.clientId !== undefined && response.clientId !== clientId)
      )
        return failure("unconfirmed")
      attempt.accepted = true
      return { route: "@retry", ok: true, ticket }
    } catch {
      return failure(attempt ? "unconfirmed" : "changed")
    } finally {
      active.delete(id)
    }
  }

  return { offer, apply }
}
