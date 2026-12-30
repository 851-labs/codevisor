import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { agentMode, inspectModes } from "./agent-modes.mjs"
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
  settledWork
} from "./delivery-rules.mjs"
import { completedPlan } from "./delivery-turn.mjs"
import { emptyMap, off } from "./initial-chat.mjs"
import { unreportedMode } from "./mode-catalog.mjs"
import { liveModes } from "./mode-runtime.mjs"
import { promptSnapshot } from "./prompt-queue.mjs"
import { validId } from "./records.mjs"

const failure = (reason) => ({ route: "@plan", ok: false, reason })

function count(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function proposal(page) {
  const item = page.items?.at(-1)
  if (
    !completedPlan(item, page.eventCursor) ||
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

function waiting(chat) {
  return (
    chat.sidebarState === "waitingForUser" &&
    chat.pendingPlanApproval === true &&
    chat.actionRequired === true &&
    chat.actionRequiredKind === "planApproval" &&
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

function publicChat(route, checkout, chat) {
  const { origin, ...fields } = chat
  return (
    directChat(route, checkout, chat) &&
    origin === "codevisor" &&
    publicSource(fields) &&
    chat.harnessId === "codex" &&
    available(chat) &&
    off(chat.isSandbox) &&
    off(chat.isRunner) &&
    chat.botId == null &&
    chat.sandboxId == null &&
    chat.latestBotMessage == null
  )
}

function source(route, navigation, page, queue, mode, pending, local) {
  if (
    !count(navigation.eventCursor) ||
    !count(page.eventCursor) ||
    (agentMode(page) !== mode && !unreportedMode(page)) ||
    page.pendingPlanApproval !== pending ||
    page.updateGate != null ||
    page.autoResume != null ||
    page.pendingQuestion != null ||
    page.actionRequiredKind != null ||
    !off(page.actionRequired) ||
    !promptSnapshot(page, queue) ||
    queue.length
  )
    return undefined
  const member = chatMembership(route, navigation)
  if (!member || !settledWork(page)) return undefined
  const { checkout, project, summary, pane } = member
  const { session } = page
  if (
    ![summary, session].every(
      (row) => publicChat(route, checkout, row) && (!pending || waiting(row))
    ) ||
    !consistentFork(summary, session) ||
    agentStatus(summary, session, navigation.sessions) !== "current" ||
    !currentConfiguration(summary, session, page.stateUpdates)
  )
    return undefined
  if (!pending && !destination(route, navigation, page)) return undefined
  const document = proposal(page)
  if (!document) return undefined
  const owner = {
    route: { ...route },
    agent: session.agentSessionId,
    account: session.harnessAccountId,
    harness: session.harnessId,
    checkout: local ? checkoutIdentity(route.root) : undefined,
    project: project.createdAt,
    pane: pane.createdAt,
    parent: session.forkedFromAgentId
  }
  return {
    owner,
    document,
    lookup: unreportedMode(page),
    turn: structuredClone(page.items.at(-1)),
    selections: structuredClone(session.configSelections),
    updates: structuredClone(
      page.stateUpdates.filter((x) => x.sessionUpdate !== "current_mode_update")
    )
  }
}

export function displayedPlan(route, navigation, page, queue) {
  if (page.pendingPlanApproval !== true) return undefined
  try {
    const result = source(route, navigation, page, queue, "plan", true, false)
    return result && { document: result.document }
  } catch {
    return undefined
  }
}

function requestKind(entry, request) {
  if (!entry || request.ticket !== entry.ticket || Object.keys(request).length !== 4)
    return undefined
  if (request.value === "" && ["keep", "inspect"].includes(request.action)) return request.action
  const modes = entry.modes
  if (
    modes &&
    request.action === modes.token &&
    modes.options.some((row) => row.id === request.value)
  )
    return "build"
  return undefined
}

export function planActions({ routes, delivery, check, verify, write, get }) {
  const pending = new WeakMap()
  const busy = new Set()

  function offer(route, navigation, page, queue) {
    if (busy.has(route.id)) return undefined
    const prior = pending.get(route)
    pending.delete(route)
    if (
      page.pendingPlanApproval !== true ||
      routes.get(route.id) !== route ||
      !delivery.currentSnapshot(route, page)
    )
      return undefined
    try {
      const target = source(route, navigation, page, queue, "plan", true, true)
      if (!target) return undefined
      const same =
        prior &&
        prior.cursor === page.eventCursor &&
        navigation.eventCursor >= prior.through &&
        isDeepStrictEqual(prior.target, target)
      const entry = same ? prior : { ticket: randomUUID(), target, cursor: page.eventCursor }
      entry.through = navigation.eventCursor
      pending.set(route, entry)
      return { document: target.document, ticket: entry.ticket, modes: entry.modes }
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
      (pendingApproval, mode) =>
      (page, { navigation, queue }) => {
        verify(route, navigation, page)
        if (
          pending.get(route) !== entry ||
          navigation.eventCursor < entry.through ||
          page.eventCursor < entry.cursor ||
          (pendingApproval && page.eventCursor !== entry.cursor) ||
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
      const { owner, lookup } = entry.target
      if (kind !== "keep" || lookup) {
        stage = "unavailable"
        modes = await inspectModes(get, owner, "plan")
        if (lookup) {
          const mode = await liveModes(write, owner, current, modes)
          if (mode !== "plan") return failure("changed")
        }
      }
      if (kind !== "keep") {
        const options = modes.filter((row) => ["agent", "agent-full-access"].includes(row.id))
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
      await write("DELETE", path + "/plan-approval", undefined, (page, state) => {
        current(page, state)
        stage = "unconfirmed"
      })
      const after = await check(route)
      cleared(after.page, after)
      if (kind === "keep") return { route: "@plan", ok: true, ticket: entry.ticket }
      stage = "cleared"
      const body = { modeId: request.value, clientActionId: randomUUID() }
      const result = await write("POST", path + "/mode", body, cleared)
      if (result?.modeId !== request.value) return failure(stage)
      if (lookup && (await liveModes(write, owner, ready, modes)) !== request.value)
        return failure(stage)
      const latest = await check(route)
      ready(latest.page, latest)
      stage = "unknown"
      const { status: sent, ticket } = await delivery.implement(route, latest, ready)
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
  if (!apply || Buffer.byteLength(line) > 1024) return failure("changed")
  try {
    const request = JSON.parse(line.slice(6))
    if (
      !validId(request?.ticket) ||
      !validId(request.session) ||
      !validId(request.action) ||
      !(request.value === "" || validId(request.value)) ||
      Object.keys(request).length !== 4
    )
      return failure("changed")
    const reply = await apply(request)
    if (reply?.route !== "@plan") return failure("unknown")
    if (reply.ok === true && reply.ticket === request.ticket) {
      const result = { route: "@plan", ok: true, ticket: request.ticket }
      if (request.action === "inspect") result.agent_modes = reply.agent_modes
      if (request.value && validId(reply.confirmed)) result.confirmed = reply.confirmed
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
