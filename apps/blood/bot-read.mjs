import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { noticeSnapshot } from "./chat-notices.mjs"

const route = "@bot-read"
const denied = { route, ok: false }

function snapshot(owner, navigation) {
  const session = navigation.sessions.find((row) => row.id === owner.session)
  const status = noticeSnapshot(session)
  const preview = session?.latestBotMessage
  if (
    !status ||
    session.unreadCount === 0 ||
    status.action ||
    !preview ||
    session.sidebarState !== "unread"
  )
    return undefined
  return { ...status, preview, count: session.unreadCount }
}

function delivered(page, rows, state) {
  const recent = rows.filter(({ line }) => !line.user)
  const last = recent.at(-1)
  if (!last || recent.length < state.count || recent.slice(-state.count).some((row) => row.clipped))
    return false
  const message = page.messages.find((row) => last.line.message === row.id)
  if (!message || message.sender === "user") return false
  const text = Array.from(message.text).slice(0, 280).join("")
  const attachmentNames = (message.attachments ?? []).map((file) => file.name)
  return isDeepStrictEqual(state.preview, { text, attachmentNames })
}

export function offerBotRead(home, before, after, page, rows) {
  const owner = home.expected
  if (owner.state !== "active" || page.working) return undefined
  const state = snapshot(owner, after)
  if (!state || !isDeepStrictEqual(state, snapshot(owner, before)) || !delivered(page, rows, state))
    return undefined
  home.read = { key: randomUUID(), state }
  return { bot_read: home.read.key, read_sequence: state.through }
}

function confirmed(owner, through, session) {
  const next = noticeSnapshot(session)
  return (
    session?.id === owner.session &&
    session.serverId === owner.server &&
    session.projectId === owner.project &&
    session.workspaceId === owner.workspace &&
    session.createdAt === owner.sessionCreated &&
    session.archivedAt == null &&
    next?.through === through &&
    next.seen === through &&
    !next.action &&
    session.unreadCount === 0 &&
    session.hasUnreadError === false
  )
}

export function botReadHandler(post, current, verify, invalidate, change) {
  if (!post) return undefined
  return async (line) => {
    if (
      typeof line === "string" &&
      (line.startsWith("@bot-read:read:") || line.startsWith("@bot-read:unread:"))
    )
      return change(line)
    const home = current()
    if (!home?.verified || home.page || !home.read || line !== route + ":" + home.read.key)
      return denied
    const { key, state } = home.read
    home.read = undefined
    const owner = home.expected
    try {
      const fresh = await verify(owner)
      if (
        home !== current() ||
        home.page ||
        !isDeepStrictEqual(state, snapshot(owner, fresh.navigation))
      )
        return denied
      const result = await post("sessions/" + encodeURIComponent(owner.session) + "/read", {
        throughSequence: state.through
      })
      if (home !== current() || home.page || !confirmed(owner, state.through, result)) return denied
      invalidate()
      return { route, ok: true, key }
    } catch {
      return denied
    }
  }
}
