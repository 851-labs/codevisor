import { advanceNotice, noticeRegressed } from "./chat-notices.mjs"
import { sidebarPacket } from "./project-packets.mjs"

const batchLimit = 64
const readerLimit = 2 ** 20

function stillCurrent(event, before, current) {
  if (!before || !current || noticeRegressed(before, current)) return false
  const action = current.actionRequired || current.hasUnreadError
  if (event.clear) return !action && current.unreadCount === 0
  if (event.action) return action
  return current.unreadCount > 0 && current.seen < before.through
}

export function sidebarNotices() {
  const queue = new Map()

  function update(known, updates) {
    for (const workspace of known.values()) {
      for (const owner of workspace.chats.values()) {
        if (!updates.has(owner)) owner.notice = undefined
      }
    }
    reconcile(updates)
  }

  function reconcile(updates) {
    for (const owner of queue.keys()) {
      if (!updates.has(owner)) queue.delete(owner)
    }

    for (const [owner, next] of updates) {
      const before = owner.notice
      const change = advanceNotice(owner, next)
      if (change) {
        const { workspaceId: workspace, id: chat } = owner.route
        queue.set(owner, { workspace, chat, ...change })
      } else if (queue.has(owner) && !stillCurrent(queue.get(owner), before, next.notice)) {
        queue.delete(owner)
      }
    }
  }

  function publish(reply) {
    if (!queue.size) return
    const notices = [...(reply.notices ?? [])]
    let bytes = Buffer.byteLength(JSON.stringify(sidebarPacket({ ...reply, notices }))) + 1
    for (const [owner, notice] of queue) {
      if (notices.length >= batchLimit) break
      bytes += Buffer.byteLength(JSON.stringify(notice)) + (notices.length ? 1 : 0)
      if (bytes >= readerLimit) break
      notices.push(notice)
      queue.delete(owner)
    }
    if (notices.length) reply.notices = notices
  }

  return {
    update,
    reconcile,
    publish,
    get pending() {
      return queue.size > 0
    }
  }
}
