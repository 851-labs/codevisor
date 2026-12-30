import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { agentMode, modeActions } from "./agent-modes.mjs"
import { chatOptions, confirmsSelection } from "./conversation-model.mjs"
import { checkoutIdentity, destination } from "./delivery-rules.mjs"
import { promptSnapshot } from "./prompt-queue.mjs"
import { runningTurn } from "./running-turn.mjs"

const failure = (reason) => ({ route: "@config", ok: false, reason })

function owner(route, { session }) {
  return {
    route: { ...route },
    checkout: checkoutIdentity(route.root),
    agent: session.agentSessionId,
    harness: session.harnessId,
    account: session.harnessAccountId
  }
}

function capture(route, navigation, page, queue) {
  if (!promptSnapshot(page, queue) || page.pendingQuestion) return undefined
  const idle = destination(route, navigation, page)
  const target = idle ?? runningTurn(route, navigation, page)
  if (!target) return undefined
  const fields = chatOptions(page)
  if (!fields) return undefined
  const mode = idle && !queue.length && agentMode(page)
  if (mode) fields.agent_mode = mode
  return { target, owner: owner(route, page), fields, queue: structuredClone(queue) }
}

function cursor(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function offered(entry, request) {
  if (!entry || entry.ticket !== request.ticket || Object.keys(request).length !== 4) return false
  const { model, parameters } = entry.snapshot.fields
  const field =
    model?.field === request.field
      ? model
      : parameters.find((option) => option.field === request.field)
  return (
    field &&
    field.current !== request.value &&
    field.options.some((option) => option.id === request.value)
  )
}

export function configActions({ routes, delivery, check, verify, write, get }) {
  const offers = new WeakMap()
  const changing = new Set()

  function offer(route, navigation, page, queue) {
    const previous = offers.get(route)
    offers.delete(route)
    if (
      routes.get(route.id) !== route ||
      changing.has(route.id) ||
      !delivery.currentSnapshot(route, page)
    )
      return undefined
    if (!cursor(page.eventCursor) || !cursor(navigation.eventCursor)) return undefined
    let snapshot
    try {
      snapshot = capture(route, navigation, page, queue)
    } catch {
      return undefined
    }
    if (!snapshot) return undefined
    const ticket =
      previous && isDeepStrictEqual(previous.snapshot, snapshot) ? previous.ticket : randomUUID()
    offers.set(route, {
      snapshot,
      ticket,
      sessionCursor: page.eventCursor,
      navCursor: navigation.eventCursor
    })
    return { config: { ticket, ...structuredClone(snapshot.fields) } }
  }

  function validate(route, entry, page, { navigation, queue }) {
    verify(route, navigation, page)
    if (
      !cursor(page.eventCursor) ||
      page.eventCursor < entry.sessionCursor ||
      !cursor(navigation.eventCursor) ||
      navigation.eventCursor < entry.navCursor ||
      !isDeepStrictEqual(capture(route, navigation, page, queue), entry.snapshot)
    )
      throw new Error("Chat configuration changed")
    entry.sessionCursor = page.eventCursor
    entry.navCursor = navigation.eventCursor
  }

  async function apply(request) {
    const id = request?.session
    const route = routes.get(id)
    const entry = offers.get(route)
    if (changing.has(id) || !offered(entry, request)) return failure("changed")
    changing.add(id)
    offers.delete(route)
    const { field, value } = request
    let dispatched = false
    try {
      const fresh = await check(route)
      validate(route, entry, fresh.page, fresh)
      const body = { configId: field, value, clientActionId: randomUUID() }
      const result = await write("POST", "sessions/" + id + "/config", body, (page, state) => {
        validate(route, entry, page, state)
        dispatched = true
      })
      if (
        !dispatched ||
        result?.configId !== field ||
        !confirmsSelection(result, fresh.page.session, field, value)
      )
        return failure("unknown")
      const { page, navigation } = await check(route)
      const update = page.stateUpdates?.findLast(
        (row) => row?.sessionUpdate === "config_option_update"
      )
      if (
        !cursor(page.eventCursor) ||
        page.eventCursor < entry.sessionCursor ||
        !cursor(navigation.eventCursor) ||
        navigation.eventCursor < entry.navCursor ||
        !isDeepStrictEqual(owner(route, page), entry.snapshot.owner) ||
        !confirmsSelection(update, page.session, field, value)
      )
        return failure("unknown")
      return { route: "@config", ok: true, ticket: entry.ticket }
    } catch (error) {
      if (!dispatched) return failure("changed")
      if ([400, 403, 404, 409, 422].includes(error?.status)) return failure("rejected")
      return failure("unknown")
    } finally {
      changing.delete(id)
    }
  }
  const mode = modeActions({ offers, routes, changing, check, validate, write, get, capture })
  return { offer, apply, mode }
}
