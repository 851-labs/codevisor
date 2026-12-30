import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { chatMembership, checkoutIdentity } from "./delivery-rules.mjs"
import { projectQuestion } from "./question.mjs"
import { validId } from "./records.mjs"

const failure = (reason) => ({ route: "@answer", ok: false, reason })
const sameSession = ["id", "projectId", "serverId", "workspaceId", "checkoutId", "createdAt"]
const sameProvider = ["harnessId", "harnessAccountId", "agentSessionId", "cwd", "origin"]

function ownership(route, navigation, page) {
  const summary = chatMembership(route, navigation)?.summary
  if (!summary || !page.session || summary.actionRequiredKind !== page.session.actionRequiredKind)
    return undefined
  if (summary.isArchived || summary.isBot || summary.isDetached || !summary.actionRequired)
    return undefined
  if (summary.sidebarState !== "waitingForUser" || summary.workingStartedAt !== undefined)
    return undefined
  if (
    sameSession.some((key) => page.session[key] !== route[key === "checkoutId" ? "checkout" : key])
  )
    return undefined
  if (page.session.cwd !== route.root || summary.checkoutId !== route.checkout) return undefined
  if (sameProvider.some((key) => page.session[key] !== summary[key])) return undefined
  try {
    return checkoutIdentity(route.root)
  } catch {
    return undefined
  }
}

function queuedFollowups(queue, id) {
  if (!Array.isArray(queue)) return false
  const seen = new Set()
  for (const item of queue) {
    if (!validId(item?.id) || seen.has(item.id) || item.sessionId !== id) return false
    if (item.origin !== undefined && item.origin !== "user") return false
    if (item.steered !== undefined && item.steered !== false) return false
    if (item.attribution != null || item.sentByAgentId != null || item.sentByAgentMachineId != null)
      return false
    if (typeof item.text !== "string" || !item.createdAt || !item.updatedAt) return false
    seen.add(item.id)
  }
  return true
}

function project(entry) {
  const reply = { question: entry.wire }
  if (entry.attempt) reply.question_status = entry.attempt.status
  return reply
}

export function questionActions({ routes, delivery, check, post }) {
  const pending = new Map()
  const attempts = new Map()

  function offer(route, navigation, page) {
    if (!delivery.currentSnapshot(route, page) || routes.get(route.id) !== route) return undefined
    for (const [id, entry] of pending) if (routes.get(id) !== entry.route) pending.delete(id)
    const prior = pending.get(route.id)
    const request = page.pendingQuestion && projectQuestion(page)
    const checkout = request && ownership(route, navigation, page)
    if (!checkout) {
      pending.delete(route.id)
      if (
        page.session?.sidebarState === "waitingForUser" &&
        ((page.session.actionRequired && page.pendingQuestion) ||
          page.pendingPlanApproval === true ||
          page.session.pendingPlanApproval === true ||
          (page.session.actionRequired &&
            ["approval", "planApproval"].includes(page.session.actionRequiredKind)))
      )
        return { question_status: "external" }
      return undefined
    }
    const unchanged =
      prior &&
      prior.route === route &&
      isDeepStrictEqual(prior.owner, route) &&
      isDeepStrictEqual(prior.checkout, checkout) &&
      page.eventCursor >= prior.cursor
    const same = unchanged && prior.request.matches(page)
    if (same && !prior.retired) {
      prior.cursor = page.eventCursor
      return project(prior)
    }

    const previous = attempts.get(route.id)
    const questionId = page.pendingQuestion.questionId
    const turn = page.items.at(-1).turnId
    const attempt =
      previous?.questionId === questionId && previous.turn === turn ? previous : undefined
    const entry = {
      owner: { ...route },
      route,
      request,
      checkout,
      questionId,
      turn,
      attempt,
      wire: { ticket: randomUUID(), ...request.wire },
      cursor: page.eventCursor,
      busy: false
    }
    if (
      !request.wire.command &&
      !request.wire.edits &&
      unchanged &&
      !attempt &&
      (same || prior.request.extendsRequest(page))
    )
      entry.wire.continuation = prior.wire.continuation ?? prior.wire.ticket
    pending.set(route.id, entry)
    return project(entry)
  }

  async function answer(input) {
    if (!input || typeof input.ticket !== "string") return failure("rejected")
    const { ticket, ...action } = input
    const entry = Array.from(pending.values()).find((item) => item.wire.ticket === ticket)
    if (!entry || entry.retired || entry.busy || entry.attempt) return failure("gone")
    entry.busy = true
    const { route, owner, request, checkout } = entry
    let rejected = false
    try {
      const { navigation, page, queue } = await check(route)
      const current = (fresh) =>
        pending.get(route.id) === entry &&
        routes.get(route.id) === route &&
        isDeepStrictEqual(route, owner) &&
        fresh.eventCursor >= entry.cursor &&
        isDeepStrictEqual(checkout, ownership(route, navigation, fresh)) &&
        request.matches(fresh)
      if (
        !current(page) ||
        !queuedFollowups(queue, route.id) ||
        !isDeepStrictEqual(page.promptQueue, queue)
      )
        return failure("gone")
      const target = request.answer(page, action)
      if (!target) {
        rejected = true
        return failure("rejected")
      }
      const { body, questionId } = target
      const path =
        "sessions/" + route.id + "/questions/" + encodeURIComponent(questionId) + "/answer"
      const receipt = await post(path, { ...body, clientActionId: randomUUID() }, (fresh) => {
        if (
          !current(fresh) ||
          fresh.eventCursor < page.eventCursor ||
          !isDeepStrictEqual(fresh.promptQueue, queue)
        )
          throw new Error("Question changed")
        entry.attempt = { questionId, turn: entry.turn, status: "uncertain" }
        attempts.set(route.id, entry.attempt)
      })
      if (receipt?.questionId !== questionId || receipt.outcome !== body.outcome)
        return failure("uncertain")
      entry.attempt.status = "accepted"
      return { route: "@answer", ok: true }
    } catch (error) {
      if (!entry.attempt) return failure("gone")
      if (error?.status === 404 || error?.status === 409) {
        entry.attempt.status = "gone"
        return failure("gone")
      }
      if (error?.status === 400) {
        if (attempts.get(route.id) === entry.attempt) attempts.delete(route.id)
        entry.attempt = undefined
        rejected = true
        return failure("rejected")
      }
      return failure("uncertain")
    } finally {
      entry.busy = false
      if (!rejected && !entry.attempt) entry.retired = true
    }
  }

  return { offer, answer }
}
