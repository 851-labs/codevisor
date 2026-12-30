import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import {
  activeChat,
  agentStatus,
  chatMembership,
  checkoutIdentity,
  unblocked
} from "./delivery-rules.mjs"
import { promptSnapshot } from "./prompt-queue.mjs"
import { timestamp } from "./records.mjs"
import { publicStep } from "./working-plan.mjs"

const statuses = new Set([
  "active",
  "paused",
  "blocked",
  "usageLimited",
  "budgetLimited",
  "complete"
])
const keys = new Set([
  "objective",
  "status",
  "activity",
  "tokenBudget",
  "tokensUsed",
  "timeUsedSeconds",
  "createdAt",
  "updatedAt"
])
const count = (value) => Number.isSafeInteger(value) && value >= 0
const failure = (reason) => ({ route: "@goal", ok: false, reason })

function validGoal(goal) {
  if (!publicSource(goal) || !Object.keys(goal).every((key) => keys.has(key))) return false
  return (
    publicStep(goal.objective) &&
    statuses.has(goal.status) &&
    [undefined, "planning", "verifying"].includes(goal.activity) &&
    (goal.tokenBudget === null || count(goal.tokenBudget)) &&
    count(goal.tokensUsed) &&
    count(goal.timeUsedSeconds) &&
    timestamp(goal.createdAt) &&
    timestamp(goal.updatedAt) &&
    Date.parse(goal.updatedAt) >= Date.parse(goal.createdAt)
  )
}

function identity(route, navigation, page, local = true) {
  if (
    !count(page.eventCursor) ||
    !count(navigation.eventCursor) ||
    page.hasNewer !== false ||
    !publicSource(page)
  )
    return undefined
  const member = chatMembership(route, navigation)
  if (!member) return undefined
  const { checkout, summary, project, pane } = member
  const session = page.session
  for (const chat of [summary, session]) {
    if (!activeChat(route, checkout, chat) || chat.latestBotMessage != null) return undefined
    const { origin, ...metadata } = chat
    if (origin !== "codevisor" || !publicSource(metadata)) return undefined
  }
  if (agentStatus(summary, session, navigation.sessions) !== "current") return undefined
  return {
    route: { ...route },
    agent: session.agentSessionId,
    account: session.harnessAccountId,
    harness: session.harnessId,
    checkout: local ? checkoutIdentity(route.root) : undefined,
    checkoutCreated: checkout.createdAt,
    project: project.createdAt,
    pane: pane.createdAt
  }
}

function snapshot(route, navigation, page, queue) {
  if (!validGoal(page.goal) || !unblocked(page) || promptSnapshot(page, queue)?.length !== 0)
    return undefined
  const owner = identity(route, navigation, page)
  if (!owner) return undefined
  const { objective, createdAt, status, tokenBudget } = page.goal
  return { owner, objective, createdAt, status, tokenBudget }
}

function allowed(request, goal) {
  if (Object.keys(request).length !== 4 || typeof request.objective !== "string") return false
  if (request.action === "edit")
    return (
      publicStep(request.objective) &&
      request.objective.trim() === request.objective &&
      request.objective !== goal.objective
    )
  if (request.objective !== "") return false
  if (request.action === "clear") return true
  if (request.action === "pause") return goal.status === "active"
  return request.action === "resume" && goal.status !== "active" && goal.status !== "complete"
}

function change(request) {
  if (request.action === "clear") return undefined
  const clientActionId = randomUUID()
  if (request.action === "edit") return { objective: request.objective, clientActionId }
  return { status: request.action === "pause" ? "paused" : "active", clientActionId }
}

function confirms(entry, body, current) {
  const previous = entry.target
  if (!body) return current === undefined
  if (
    !validGoal(current) ||
    current.createdAt !== previous.createdAt ||
    current.tokenBudget !== previous.tokenBudget ||
    Date.parse(current.updatedAt) < entry.updated
  )
    return false
  if (body.objective) return current.objective === body.objective
  return current.status === body.status && current.objective === previous.objective
}

export function displayedGoal(route, navigation, page) {
  if (!validGoal(page.goal) || !identity(route, navigation, page, false)) return undefined
  return goalCard(page, "")
}

function goalCard(page, ticket) {
  const { objective, status, activity, tokensUsed, timeUsedSeconds, tokenBudget } = page.goal
  return {
    goal: {
      ticket,
      objective,
      status,
      activity,
      used: tokensUsed,
      seconds: timeUsedSeconds,
      budget: tokenBudget ?? 0
    }
  }
}

export function goalActions({ routes, delivery, check, verify, write }) {
  const offers = new WeakMap()
  const changing = new Set()

  function offer(route, navigation, page, queue) {
    const last = offers.get(route)
    offers.delete(route)
    if (
      routes.get(route.id) !== route ||
      changing.has(route.id) ||
      !delivery.currentSnapshot(route, page)
    )
      return undefined
    let target
    try {
      target = snapshot(route, navigation, page, queue)
    } catch {
      return undefined
    }
    if (!target) return undefined
    const updated = Date.parse(page.goal.updatedAt)
    if (last && last.target.createdAt === target.createdAt && updated < last.updated)
      return undefined
    const ticket = last && isDeepStrictEqual(last.target, target) ? last.ticket : randomUUID()
    offers.set(route, {
      ticket,
      target,
      updated,
      cursor: page.eventCursor,
      nav: navigation.eventCursor
    })
    return goalCard(page, ticket)
  }

  function validate(route, entry, page, { navigation, queue }) {
    verify(route, navigation, page)
    if (
      !delivery.currentSnapshot(route, page) ||
      Date.parse(page.goal?.updatedAt) < entry.updated ||
      page.eventCursor < entry.cursor ||
      navigation.eventCursor < entry.nav ||
      !isDeepStrictEqual(snapshot(route, navigation, page, queue), entry.target)
    )
      throw new Error("Goal changed")
    entry.updated = Date.parse(page.goal.updatedAt)
    entry.cursor = page.eventCursor
    entry.nav = navigation.eventCursor
  }

  async function apply(request) {
    const id = request?.session
    const route = routes.get(id)
    const entry = offers.get(route)
    if (
      entry &&
      request.ticket === entry.ticket &&
      request.action === "edit" &&
      !publicStep(request.objective)
    )
      return failure("invalid")
    if (
      !entry ||
      changing.has(id) ||
      request.ticket !== entry.ticket ||
      !allowed(request, entry.target)
    )
      return failure("changed")
    offers.delete(route)
    changing.add(id)
    let sent = false
    try {
      const fresh = await check(route)
      validate(route, entry, fresh.page, fresh)
      const body = change(request)
      const result = await write(
        body ? "POST" : "DELETE",
        "sessions/" + id + "/goal",
        body,
        (page, state) => {
          validate(route, entry, page, state)
          sent = true
        }
      )
      if (!sent || !confirms(entry, body, result)) return failure("unconfirmed")
      const { navigation, page } = await check(route)
      if (
        page.eventCursor < entry.cursor ||
        navigation.eventCursor < entry.nav ||
        !isDeepStrictEqual(identity(route, navigation, page), entry.target.owner) ||
        !confirms(entry, body, page.goal)
      )
        return failure("unconfirmed")
      return { route: "@goal", ok: true, ticket: entry.ticket }
    } catch {
      return failure(sent ? "unconfirmed" : "changed")
    } finally {
      changing.delete(id)
    }
  }
  return { offer, apply }
}
