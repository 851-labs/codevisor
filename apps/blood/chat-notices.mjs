import { publicSource } from "./conversation-visibility.mjs"

export function noticeSnapshot(session) {
  if (!session) return undefined
  const { origin, ...chat } = session
  const archived = chat.isArchived || chat.archivedAt != null
  if (origin !== "codevisor" || archived || chat.isDetached || !publicSource(chat)) return undefined

  const { latestAttentionSequence: through, lastSeenAttentionSequence: seen, unreadCount } = chat
  if (!count(through) || !count(seen) || !count(unreadCount) || seen > through) return undefined
  const { actionRequired, hasUnreadError } = chat
  if (typeof hasUnreadError !== "boolean" || typeof actionRequired !== "boolean") return undefined

  const action = actionRequired || hasUnreadError || chat.pendingPlanApproval === true
  const unread = through > seen && (action || unreadCount > 0)
  return { through, seen, action, unread, unreadCount, actionRequired, hasUnreadError }
}

export function advanceNotice(previous, next) {
  const old = previous.notice
  const current = next.notice
  if (old && current && noticeRegressed(old, current)) return undefined

  previous.notice = current
  if (!old || !current) return undefined
  if (requiresAction(old, current)) return { action: true }
  if (finished(old, current)) return { action: false }
  if (noteworthy(old) && !noteworthy(current)) return { clear: true }
  return undefined
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0
}

export function noticeRegressed(old, current) {
  return current.through < old.through || current.seen < old.seen
}

function requiresAction(old, current) {
  return (
    (current.actionRequired && !old.actionRequired) ||
    (current.hasUnreadError && !old.hasUnreadError)
  )
}

function finished(old, current) {
  return old.unreadCount === 0 && current.unreadCount > 0 && current.through > old.through
}

function noteworthy(state) {
  return state.unreadCount > 0 || state.hasUnreadError || state.actionRequired
}
