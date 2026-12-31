import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { botQuestionView, botWaiting } from "./bot-questions.mjs"
import { agentStatus, chatMembership, checkoutIdentity, directChat } from "./delivery-rules.mjs"
import { projectQuestion } from "./question.mjs"
import { validId } from "./records.mjs"
import { withWorkspaceAgent } from "./workspace-agent.mjs"

const failure = (reason) => ({ route: "@answer", ok: false, reason })
const sameSession = ["id", "projectId", "serverId", "workspaceId", "checkoutId", "createdAt"]
const sameProvider = ["harnessId", "harnessAccountId", "agentSessionId", "cwd", "origin"]

function waitingChild(route, navigation, page, { summary, checkout }) {
  if (!directChat(route, checkout, summary) || !directChat(route, checkout, page.session))
    return false
  if (agentStatus(summary, page.session, navigation.sessions) !== "current") return false
  if (!queuedFollowups(page.promptQueue, route.id)) return false
  return (
    summary.actionRequired === true &&
    !summary.pendingPlanApproval &&
    !summary.hasUnreadError &&
    !summary.talkingToAgent &&
    summary.lastTurnFailure == null &&
    summary.updateGate == null &&
    summary.autoResume == null
  )
}

function ownership(route, navigation, page) {
  const membership = chatMembership(route, navigation)
  const summary = membership?.summary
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
  if (
    (route.botAgent || route.workspaceAgent) &&
    !waitingChild(route, navigation, page, membership)
  )
    return undefined
  try {
    return checkoutIdentity(route.root, route)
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

export function questionActions({ routes, delivery, check, post, checkedChat, write }) {
  const pending = new Map()
  const attempts = new Map()
  const cursors = new WeakMap()

  function currentOwnership(
    route,
    navigation,
    page,
    target = withWorkspaceAgent(route, navigation, page)
  ) {
    if (route.botAgent || target.workspaceAgent) {
      const cursor = navigation?.eventCursor
      if (!Number.isSafeInteger(cursor) || cursor < (cursors.get(route) ?? 0)) return undefined
      cursors.set(route, cursor)
    }
    const checkout = ownership(target, navigation, page)
    return checkout && target.workspaceAgent
      ? { checkout, workspaceAgent: target.workspaceAgent }
      : checkout
  }

  async function offerBot(editor, listing, context, active) {
    const route = editor.route
    const id = route.session
    const prior = pending.get(id)
    if (!active()) return undefined
    const waiting = botWaiting(route, listing)
    const cursor = context?.eventCursor
    const valid = Number.isSafeInteger(cursor) && cursor >= (cursors.get(editor) ?? 0)
    if (valid) cursors.set(editor, cursor)
    if (waiting && valid && context.pendingQuestion) {
      try {
        const fresh = await checkedChat(id, "bot")
        if (!active() || pending.get(id) !== prior) return undefined
        const view = botQuestionView(editor, fresh, { listing, context })
        const request = view && projectQuestion(view.page)
        if (request && queuedFollowups(fresh.queue, id))
          return register(id, route, view.page, request, view.checkout, { editor, active })
      } catch {
        if (!active() || pending.get(id) !== prior) return undefined
      }
    }
    pending.delete(id)
    return waiting ? { question_status: "external" } : undefined
  }

  function offer(route, navigation, page) {
    if (!delivery.currentSnapshot(route, page) || routes.get(route.id) !== route) return undefined
    for (const [id, entry] of pending)
      if (entry.bot ? !entry.bot.active() : routes.get(id) !== entry.route) pending.delete(id)
    const target = page.pendingQuestion && withWorkspaceAgent(route, navigation, page)
    const request = target && projectQuestion(page, target)
    const checkout = request && currentOwnership(route, navigation, page, target)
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
    return register(route.id, route, page, request, checkout)
  }

  function register(id, route, page, request, checkout, bot) {
    const prior = pending.get(id)
    const unchanged =
      prior &&
      prior.route === route &&
      isDeepStrictEqual(prior.owner, route) &&
      isDeepStrictEqual(prior.checkout, checkout) &&
      page.eventCursor >= prior.cursor
    const same = unchanged && prior.request.matches(page)
    if (same && !prior.retired) {
      prior.cursor = page.eventCursor
      prior.bot = bot
      return project(prior)
    }

    const previous = attempts.get(id)
    const questionId = page.pendingQuestion.questionId
    const turn = page.items.at(-1).turnId
    const attempt =
      previous?.questionId === questionId && previous.turn === turn ? previous : undefined
    const entry = {
      id,
      bot,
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
    pending.set(id, entry)
    return project(entry)
  }

  async function answer(input) {
    if (!input || typeof input.ticket !== "string") return failure("rejected")
    const { ticket, ...action } = input
    const entry = Array.from(pending.values()).find((item) => item.wire.ticket === ticket)
    if (!entry || entry.retired || entry.busy || entry.attempt) return failure("gone")
    entry.busy = true
    const { id, bot, route, owner, request, checkout } = entry
    let rejected = false
    try {
      if (bot && !bot.active()) return failure("gone")
      let snapshot
      if (bot) snapshot = await checkedChat(id, "bot")
      else snapshot = await check(route)
      const { navigation, queue } = snapshot
      const current = (fresh, listing) => {
        if (pending.get(id) !== entry || !isDeepStrictEqual(route, owner)) return undefined
        if (bot ? !bot.active() : routes.get(id) !== route) return undefined
        const latest = route.botAgent || checkout.workspaceAgent ? listing?.navigation : navigation
        if (checkout.workspaceAgent && !isDeepStrictEqual(listing?.queue, fresh.promptQueue))
          return undefined
        const view = bot
          ? botQuestionView(bot.editor, { ...listing, page: fresh })
          : { page: fresh, checkout: currentOwnership(route, latest, fresh) }
        if (
          !view ||
          view.page.eventCursor < entry.cursor ||
          !isDeepStrictEqual(checkout, view.checkout) ||
          !request.matches(view.page)
        )
          return undefined
        return view.page
      }
      const page = current(snapshot.page, snapshot)
      if (!page || !queuedFollowups(queue, id) || !isDeepStrictEqual(page.promptQueue, queue))
        return failure("gone")
      const target = request.answer(page, action)
      if (!target) {
        rejected = true
        return failure("rejected")
      }
      const { body, questionId } = target
      const path = "sessions/" + id + "/questions/" + encodeURIComponent(questionId) + "/answer"
      const validate = (fresh, listing) => {
        if (
          !current(fresh, listing) ||
          fresh.eventCursor < page.eventCursor ||
          !isDeepStrictEqual(fresh.promptQueue, queue)
        )
          throw new Error("Question changed")
        entry.attempt = { questionId, turn: entry.turn, status: "uncertain" }
        attempts.set(id, entry.attempt)
      }
      const payload = { ...body, clientActionId: randomUUID() }
      let receipt
      if (bot) receipt = await write("POST", path, payload, validate, "bot")
      else if (checkout.workspaceAgent)
        receipt = await write("POST", path, payload, validate, "workspace-agent")
      else receipt = await post(path, payload, validate)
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
        if (attempts.get(id) === entry.attempt) attempts.delete(id)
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

  return { offer, offerBot, answer }
}
