import { hash, randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { noticeSnapshot } from "./chat-notices.mjs"

const route = "@bot-read"
const denied = { route, ok: false }

function summary(session) {
  const snapshot = noticeSnapshot(session)
  if (!snapshot || session.archivedAt != null) return undefined
  return {
    through: snapshot.through,
    seen: snapshot.seen,
    count: session.unreadCount,
    action: session.actionRequired || session.pendingPlanApproval === true,
    error: session.hasUnreadError
  }
}

function attention(owner, state) {
  return {
    key: "bot:" + hash("sha256", JSON.stringify(owner)),
    through: state.through,
    seen: state.seen,
    unread: state.count > 0,
    action: state.action,
    error: state.error
  }
}

export function alertRows({ rows, routes }, navigation) {
  const sessions = new Map(navigation.sessions.map((session) => [session?.id, session]))
  const alerts = []
  for (const { id, name } of rows) {
    const owner = routes.get(id)
    if (owner?.state !== "active") continue
    const state = summary(sessions.get(owner.session))
    if (state) alerts.push({ id, name, attention: attention(owner, state) })
  }
  return alerts
}

function unread(state) {
  return state.count > 0 || state.error
}

function confirmed(owner, state, result, action) {
  const next = summary(result)
  if (
    !next ||
    next.through !== state.through ||
    result.id !== owner.session ||
    result.serverId !== owner.server ||
    result.projectId !== owner.project ||
    result.workspaceId !== owner.workspace ||
    result.createdAt !== owner.sessionCreated
  )
    return false
  if (action === "read") return next.seen === state.through && !unread(next)
  return next.seen === state.seen && next.count > 0 && !next.error
}

export function botMarks(post, verify, invalidate) {
  const offered = new Map()
  let busy = false

  function project(rows, editors, navigation, reset = false) {
    if (reset) offered.clear()
    const sessions = new Map(navigation.sessions.map((session) => [session?.id, session]))
    for (const row of rows) {
      const editor = editors.get(row.id)
      if (!editor) continue
      const state = summary(sessions.get(editor.route.session))
      if (!state) {
        offered.delete(row.id)
        continue
      }
      row.attention = attention(editor.route, state)
      if (!post || busy) continue
      let offer = offered.get(row.id)
      if (editor !== offer?.editor || !isDeepStrictEqual(offer.state, state)) {
        offer = { editor, state, ticket: randomUUID() }
        offered.set(row.id, offer)
      }
      row.attention.ticket = offer.ticket
    }
  }

  async function change(line) {
    if (!post || busy || typeof line !== "string" || line.length > 100) return denied
    const offer = Array.from(offered.values()).find(({ ticket }) => line.endsWith(":" + ticket))
    if (!offer) return denied
    const { editor, state, ticket } = offer
    const action = unread(state) ? "read" : "unread"
    if (line !== route + ":" + action + ":" + ticket) return denied
    busy = true
    offered.delete(editor.route.id)
    const current = invalidate(editor)
    try {
      const { navigation } = await verify(editor)
      const owner = editor.route
      const fresh = navigation.sessions.find((row) => row?.id === owner.session)
      if (!current() || !isDeepStrictEqual(summary(fresh), state)) return denied
      const result = await post(
        "sessions/" + encodeURIComponent(owner.session) + "/" + action,
        action === "read" ? { throughSequence: state.through } : {}
      )
      if (!current() || !confirmed(owner, state, result, action)) return denied
      return { route, ok: true, key: ticket }
    } catch {
      return denied
    } finally {
      busy = false
    }
  }
  return { project, change }
}
