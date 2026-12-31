import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { agentMode, inspectModes } from "./agent-modes.mjs"
import { answerPlan, openClaudePlan } from "./claude-plan.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { progressText, publicSnapshot } from "./conversation.mjs"
import {
  agentStatus,
  available,
  chatMembership,
  checkoutIdentity,
  consistentFork,
  currentConfiguration,
  destination,
  directChat,
  noPendingWork,
  settledWork
} from "./delivery-rules.mjs"
import { completedPlan } from "./delivery-turn.mjs"
import { emptyMap, off } from "./initial-chat.mjs"
import { unreportedMode } from "./mode-catalog.mjs"
import { liveModes } from "./mode-runtime.mjs"
import { plainPrompt } from "./prompt-input.mjs"
import { promptSnapshot } from "./prompt-queue.mjs"
import { validId } from "./records.mjs"

const failure = (reason) => ({ route: "@plan", ok: false, reason })

function count(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function proposal(page, claude) {
  const item = page.items?.at(-1)
  if (
    !(claude ? openClaudePlan(page) : completedPlan(item, page.eventCursor)) ||
    !publicSnapshot(page, page.items.length - 1) ||
    !count(item.revision) ||
    !item.revision ||
    !count(item.sequence) ||
    !validId(item.id)
  )
    return undefined
  const text = progressText(item.planDocument)
  if (!text?.trim()) return undefined
  return text
}

function waiting(chat, claude) {
  return (
    chat.sidebarState === "waitingForUser" &&
    chat.pendingPlanApproval === !claude &&
    chat.actionRequired === true &&
    chat.actionRequiredKind === (claude ? "approval" : "planApproval") &&
    chat.workingStartedAt == null &&
    off(chat.hasUnreadError) &&
    off(chat.talkingToAgent) &&
    chat.lastTurnFailure == null &&
    chat.updateGate == null &&
    chat.autoResume == null &&
    chat.pendingQuestion == null &&
    emptyMap(chat.unavailableConfigSelections)
  )
}

function publicChat(route, checkout, chat, claude) {
  const { origin, ...fields } = chat
  return (
    directChat(route, checkout, chat) &&
    origin === "codevisor" &&
    publicSource(fields) &&
    chat.harnessId === (claude ? "claude-code" : "codex") &&
    available(chat) &&
    off(chat.isSandbox) &&
    off(chat.isRunner) &&
    chat.botId == null &&
    chat.sandboxId == null &&
    chat.latestBotMessage == null
  )
}

function source(route, navigation, page, queue, mode, pending, local) {
  const claude = page.session?.harnessId === "claude-code"
  if (claude && !pending) return undefined
  if (
    !count(navigation.eventCursor) ||
    !count(page.eventCursor) ||
    (agentMode(page) !== mode && !unreportedMode(page)) ||
    page.pendingPlanApproval !== (pending && !claude) ||
    page.updateGate != null ||
    page.autoResume != null ||
    (!claude && page.pendingQuestion != null) ||
    page.actionRequiredKind != null ||
    !off(page.actionRequired) ||
    !promptSnapshot(page, queue) ||
    queue.length
  )
    return undefined
  const member = chatMembership(route, navigation)
  if (!member || !(claude ? noPendingWork(page) : settledWork(page))) return undefined
  const { checkout, project, summary, pane } = member
  const { session } = page
  if (
    ![summary, session].every(
      (row) => publicChat(route, checkout, row, claude) && (!pending || waiting(row, claude))
    ) ||
    !consistentFork(summary, session) ||
    agentStatus(summary, session, navigation.sessions) !== "current" ||
    !currentConfiguration(summary, session, page.stateUpdates)
  )
    return undefined
  if (!pending && !destination(route, navigation, page)) return undefined
  const document = proposal(page, claude)
  if (!document) return undefined
  const owner = {
    route: { ...route },
    agent: session.agentSessionId,
    account: session.harnessAccountId,
    harness: session.harnessId,
    checkout: local ? checkoutIdentity(route.root, route) : undefined,
    project: project.createdAt,
    pane: pane?.createdAt,
    parent: session.forkedFromAgentId
  }
  return {
    owner,
    document,
    lookup: unreportedMode(page),
    questionId: claude ? page.pendingQuestion.questionId : undefined,
    turn: structuredClone(page.items.at(-1)),
    selections: structuredClone(session.configSelections),
    updates: structuredClone(
      page.stateUpdates.filter((x) => x.sessionUpdate !== "current_mode_update")
    )
  }
}

function pendingPlan(page) {
  return (
    page.pendingPlanApproval === true ||
    (page.session?.harnessId === "claude-code" &&
      page.pendingQuestion?.questions?.[0]?.id === "exit_plan_mode")
  )
}

export function displayedPlan(route, navigation, page, queue) {
  if (!pendingPlan(page)) return undefined
  try {
    const result = source(route, navigation, page, queue, "plan", true, false)
    return result && { document: result.document }
  } catch {
    return undefined
  }
}

function validFields(request) {
  const hasNote = Object.hasOwn(request, "note")
  if (Object.keys(request).length !== (hasNote ? 5 : 4)) return false
  if (!hasNote) return true
  const { action, note } = request
  return action !== "inspect" && plainPrompt(note) && Buffer.byteLength(note) <= 4096
}

function requestKind(entry, request) {
  if (!entry || request.ticket !== entry.ticket || !validFields(request)) return undefined
  if (request.value === "" && ["keep", "inspect"].includes(request.action)) return request.action
  const modes = entry.modes
  if (
    modes &&
    request.action === modes.token &&
    !(entry.target.questionId && request.note) &&
    modes.options.some((row) => row.id === request.value)
  )
    return "build"
  return undefined
}

export function planActions({ routes, delivery, check, verify, write, get }) {
  const pending = new WeakMap()
  const answered = new WeakMap()
  const busy = new Set()

  function offer(route, navigation, page, queue) {
    if (busy.has(route.id)) return undefined
    const prior = pending.get(route)
    pending.delete(route)
    if (
      !pendingPlan(page) ||
      routes.get(route.id) !== route ||
      !delivery.currentSnapshot(route, page)
    )
      return undefined
    try {
      const target = source(route, navigation, page, queue, "plan", true, true)
      if (!target) return undefined
      if (target.questionId && answered.get(route) === target.questionId)
        return { document: target.document }
      const same =
        prior &&
        prior.cursor === page.eventCursor &&
        navigation.eventCursor >= prior.through &&
        isDeepStrictEqual(prior.target, target)
      const entry = same ? prior : { ticket: randomUUID(), target, cursor: page.eventCursor }
      entry.through = navigation.eventCursor
      pending.set(route, entry)
      return {
        document: target.document,
        ticket: entry.ticket,
        modes: entry.modes,
        ...(target.questionId ? { claude: true } : {})
      }
    } catch {
      return undefined
    }
  }

  async function apply(request) {
    const route = routes.get(request?.session)
    const entry = pending.get(route)
    const kind = requestKind(entry, request)
    if (!kind || busy.has(route.id)) return failure("changed")
    busy.add(route.id)
    let stage = "changed"
    const validate =
      (pendingApproval, mode, allowAdvance = false) =>
      (page, { navigation, queue }) => {
        verify(route, navigation, page)
        if (
          pending.get(route) !== entry ||
          navigation.eventCursor < entry.through ||
          page.eventCursor < entry.cursor ||
          (pendingApproval && !allowAdvance && page.eventCursor !== entry.cursor) ||
          !isDeepStrictEqual(
            source(route, navigation, page, queue, mode, pendingApproval, true),
            entry.target
          )
        )
          throw new Error("Plan changed")
        entry.cursor = page.eventCursor
        entry.through = navigation.eventCursor
      }
    const current = validate(true, "plan")
    const cleared = validate(false, "plan")
    const ready = validate(false, request.value)
    const path = "sessions/" + route.id
    try {
      const first = await check(route)
      current(first.page, first)
      let modes
      const { owner, lookup, questionId } = entry.target
      if (kind !== "keep" || lookup) {
        stage = "unavailable"
        modes = await inspectModes(get, owner, "plan")
        if (lookup) {
          const mode = await liveModes(write, owner, current, modes)
          if (mode !== "plan") return failure("changed")
        }
      }
      if (kind !== "keep") {
        const choices = questionId
          ? ["default", "acceptEdits", "bypassPermissions"]
          : ["agent", "agent-full-access"]
        const options = modes.filter((row) => choices.includes(row.id))
        if (!options.length) return failure(stage)
        stage = "changed"
        if (kind === "inspect") {
          const after = await check(route)
          current(after.page, after)
          entry.available = modes
          entry.modes = { token: randomUUID(), current: "plan", options }
          return { route: "@plan", ok: true, ticket: entry.ticket, agent_modes: entry.modes }
        }
        if (!isDeepStrictEqual(entry.available, modes)) return failure("changed")
      }
      stage = "changed"
      const note = request.note?.trim() ?? ""
      if (questionId) {
        const answer = answerPlan(questionId, kind === "build", note)
        let confirm = current
        if (kind === "build") {
          const body = { modeId: request.value, clientActionId: randomUUID() }
          const result = await write("POST", path + "/mode", body, (page, state) => {
            current(page, state)
            stage = "unconfirmed"
          })
          if (result?.modeId !== request.value) return failure(stage)
          const updated = validate(true, request.value, true)
          if (lookup && (await liveModes(write, owner, updated, modes)) !== request.value)
            return failure(stage)
          const next = await check(route)
          updated(next.page, next)
          confirm = validate(true, request.value)
        }
        const receipt = await write(
          "POST",
          path + answer.path,
          answer.body,
          (page, state) => {
            confirm(page, state)
            stage = "unconfirmed"
            answered.set(route, questionId)
          },
          "plan"
        )
        if (receipt?.outcome !== "answered" || receipt.questionId !== questionId)
          return failure(stage)
        return { route: "@plan", ok: true, ticket: entry.ticket }
      }
      await write("DELETE", path + "/plan-approval", undefined, (page, state) => {
        current(page, state)
        stage = "unconfirmed"
      })
      const after = await check(route)
      cleared(after.page, after)
      if (kind === "keep" && !note) return { route: "@plan", ok: true, ticket: entry.ticket }
      let latest = after
      let promptCheck = cleared
      let text = note
      if (kind === "build") {
        stage = "cleared"
        const body = { modeId: request.value, clientActionId: randomUUID() }
        const result = await write("POST", path + "/mode", body, cleared)
        if (result?.modeId !== request.value) return failure(stage)
        if (lookup && (await liveModes(write, owner, ready, modes)) !== request.value)
          return failure(stage)
        latest = await check(route)
        ready(latest.page, latest)
        promptCheck = ready
        text = note ? "Implement the plan.\n\n" + note : "Implement the plan."
      }
      stage = "unknown"
      const { status: sent, ticket } = await delivery.implement(route, latest, promptCheck, text)
      if (sent !== "accepted") return failure(sent === "blocked" ? "unsent" : "unknown")
      return { route: "@plan", ok: true, ticket: entry.ticket, confirmed: ticket }
    } catch {
      return failure(stage)
    } finally {
      busy.delete(route.id)
      if (kind !== "inspect" && pending.get(route) === entry) pending.delete(route)
    }
  }

  return { offer, apply }
}

export async function planReply(line, apply) {
  if (!apply || Buffer.byteLength(line) > 10240) return failure("changed")
  try {
    const request = JSON.parse(line.slice(6))
    if (
      !validId(request?.ticket) ||
      !validId(request.session) ||
      !validId(request.action) ||
      !(request.value === "" || validId(request.value)) ||
      !validFields(request)
    )
      return failure("changed")
    const reply = await apply(request)
    if (reply?.route !== "@plan") return failure("unknown")
    if (reply.ok === true && reply.ticket === request.ticket) {
      const result = { route: "@plan", ok: true, ticket: request.ticket }
      if (request.action === "inspect") result.agent_modes = reply.agent_modes
      if ((request.value || request.note) && validId(reply.confirmed))
        result.confirmed = reply.confirmed
      return result
    }
    if (
      reply.ok === false &&
      ["changed", "unavailable", "unconfirmed", "cleared", "unsent"].includes(reply.reason)
    )
      return failure(reply.reason)
  } catch {}
  return failure("unknown")
}
