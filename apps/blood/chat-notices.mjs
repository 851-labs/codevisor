import { publicSource } from "./conversation-visibility.mjs"

function count(value) {
  return Number.isSafeInteger(value) && value >= 0
}

export function noticeSnapshot(session) {
  if (!session) return undefined
  const { origin, ...chat } = session
  if (origin !== "codevisor" || chat.isArchived || chat.isDetached || !publicSource(chat))
    return undefined
  const { latestAttentionSequence: through, lastSeenAttentionSequence: seen, unreadCount } = chat
  if (!count(through) || !count(seen) || !count(unreadCount) || seen > through) return undefined
  if (typeof chat.hasUnreadError !== "boolean" || typeof chat.actionRequired !== "boolean")
    return undefined
  const action = chat.actionRequired || chat.hasUnreadError || chat.pendingPlanApproval === true
  return { through, seen, action, unread: through > seen && (action || unreadCount > 0) }
}

export function advanceNotice(previous, next) {
  const old = previous.notice
  const current = next.notice
  if (!current) {
    previous.notice = undefined
    return undefined
  }
  if (old && (current.through < old.through || current.seen < old.seen)) return undefined
  previous.notice = current
  if (!old) return undefined
  if (!current.unread) return old.unread ? { clear: true } : undefined
  if (current.through === old.through) return undefined
  return { action: current.action }
}
