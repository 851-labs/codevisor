import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { promptSnapshot } from "./prompt-queue.mjs"
import { stoppableTurn } from "./running-turn.mjs"

const failure = (reason) => ({ route: "@stop", ok: false, reason })

export function stopActions({
  routes,
  delivery,
  check,
  verify,
  write,
  now = () => performance.now()
}) {
  const offered = new WeakMap()
  const pending = new WeakMap()
  const active = new Set()

  function offer(route, navigation, page, queue) {
    const previous = offered.get(route)
    offered.delete(route)
    if (routes.get(route.id) !== route || active.has(route.id)) return undefined
    if (!delivery.currentSnapshot(route, page)) return undefined
    const turn = stoppableTurn(route, navigation, page)
    if (!turn) return undefined
    const last = pending.get(route)
    const waiting = last?.provider === turn.provider
    if (waiting && now() - last.at < 2000) return { stopping: true }
    if (!waiting) pending.delete(route)
    if (!promptSnapshot(page, queue)) return undefined
    let checkout
    try {
      checkout = checkoutIdentity(route.root, route)
    } catch {
      return undefined
    }
    const current = {
      turn,
      owner: { ...route },
      checkout,
      queue: structuredClone(queue)
    }
    const ticket =
      previous && isDeepStrictEqual(previous.current, current) ? previous.ticket : randomUUID()
    offered.set(route, {
      current,
      ticket,
      cursor: page.eventCursor,
      navigation: navigation.eventCursor
    })
    return waiting ? { stop_ticket: ticket, stop_delayed: true } : { stop_ticket: ticket }
  }

  function validate(route, entry, page, { navigation, queue }) {
    verify(route, navigation, page)
    const { current } = entry
    if (
      page.eventCursor < entry.cursor ||
      navigation.eventCursor < entry.navigation ||
      !isDeepStrictEqual(current.owner, route) ||
      !isDeepStrictEqual(current.checkout, checkoutIdentity(route.root, route)) ||
      current.turn.target !== stoppableTurn(route, navigation, page)?.target ||
      !isDeepStrictEqual(current.queue, promptSnapshot(page, queue))
    )
      throw new Error("Active turn changed")
    entry.cursor = page.eventCursor
    entry.navigation = navigation.eventCursor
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
    let dispatched = false
    try {
      const snapshot = await check(route)
      validate(route, entry, snapshot.page, snapshot)
      const body = { clientActionId: randomUUID() }
      const result = await write("POST", "sessions/" + id + "/cancel", body, (page, fresh) => {
        validate(route, entry, page, fresh)
        dispatched = true
      })
      if (!dispatched || !isDeepStrictEqual(result, { cancelled: true }))
        return failure("unconfirmed")
      return { route: "@stop", ok: true, ticket: entry.ticket }
    } catch {
      return failure(dispatched ? "unconfirmed" : "changed")
    } finally {
      if (dispatched) pending.set(route, { provider: entry.current.turn.provider, at: now() })
      active.delete(id)
    }
  }

  return { offer, apply }
}
