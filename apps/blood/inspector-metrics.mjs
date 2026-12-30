import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { inspectedSession } from "./inspector-tasks.mjs"
import { availableContext, contextSummary, inspectorLimits } from "./inspector-usage.mjs"
import { validId } from "./records.mjs"
import { projectNavigation } from "./workspaces.mjs"

const usage =
  /^@usage:([A-Za-z0-9_-]{1,128}):([a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}):([1-9]\d{0,19})$/

export function usageRoute(line) {
  return usage.exec(line)
}

export function inspectorMetrics({ info, routes, get, post, verifyTab }) {
  const offered = new WeakMap()
  const enabled = typeof post === "function"
  function offer(owner, nav, page, reply) {
    if (!owner || owner.path || !reply.ok || reply.route !== owner.id) return
    try {
      const old = offered.get(owner)
      const state = binding(owner, nav, page)
      if (!state || (old && (state.global < old.global || state.local < old.local))) {
        offered.delete(owner)
        return
      }
      const totals = contextSummary(page.usage ?? page.session.usage)
      if (totals) reply.token_usage = totals
      if (!enabled) return
      const key = old && sameIdentity(old, state) ? old.key : randomUUID()
      offered.set(owner, { ...state, key })
      reply.usage_key = key
    } catch {
      offered.delete(owner)
    }
  }

  async function check(owner, initial) {
    const nav = await get("navigation")
    const fresh = projectNavigation(info, nav).routes.get(owner.id)
    verifyTab(initial.route, fresh)
    const page = await get("sessions/" + owner.id)
    const current = binding(owner, nav, page)
    if (
      !current ||
      current.global < initial.global ||
      current.local < initial.local ||
      !sameIdentity(initial, current) ||
      routes.get(owner.id) !== owner ||
      offered.get(owner)?.key !== initial.key
    )
      throw new Error("Chat changed")
    return current
  }

  async function load(line, match) {
    const [, id, key] = match
    const owner = routes.get(id)
    const initial = offered.get(owner)
    if (!enabled || !initial || initial.key !== key || !isDeepStrictEqual(initial.route, owner))
      return { route: line, ok: false }
    const current = await check(owner, initial)
    const base = "sessions/" + id + "/"
    const results = await Promise.allSettled([
      get(base + "context").then(availableContext),
      limitsForChat(get, base, current)
    ])
    await check(owner, { ...current, key })
    const context = results[0].value
    const limits = results[1].value
    if (!context && !limits) return { route: line, ok: false }
    return { route: line, ok: true, metrics: { context, limits } }
  }
  return { offer, load }
}

function binding(owner, nav, page) {
  const session = inspectedSession(owner, nav, page)
  if (
    !session ||
    !validId(session.harnessId) ||
    (session.harnessAccountId !== undefined && !validId(session.harnessAccountId))
  )
    return undefined
  return {
    route: { ...owner },
    harness: session.harnessId,
    account: session.harnessAccountId,
    agent: session.agentSessionId,
    model: session.configSelections?.model,
    global: nav.eventCursor,
    local: page.eventCursor
  }
}

function sameIdentity(a, b) {
  return (
    a.harness === b.harness &&
    a.agent === b.agent &&
    a.account === b.account &&
    a.model === b.model &&
    isDeepStrictEqual(a.route, b.route)
  )
}

async function activeAccount(get, harness) {
  const rows = await get("harnesses/" + harness + "/accounts")
  if (!Array.isArray(rows) || rows.length > 512) throw new Error("No verified accounts")
  const ids = new Set()
  let selected
  for (const row of rows) {
    if (
      !publicSource(row) ||
      row.harnessId !== harness ||
      !validId(row.id) ||
      typeof row.isActive !== "boolean" ||
      ids.has(row.id.toLowerCase()) ||
      (row.isActive && selected)
    )
      throw new Error("Invalid account")
    ids.add(row.id.toLowerCase())
    if (row.isActive) selected = row.id
  }
  return selected
}

async function limitsForChat(get, base, { harness, account }) {
  const selected = account ?? (await activeAccount(get, harness))
  const limits = await get(base + "usage-limits")
  if (!account && selected !== (await activeAccount(get, harness))) return undefined
  return inspectorLimits(limits, { harness, account: selected })
}
