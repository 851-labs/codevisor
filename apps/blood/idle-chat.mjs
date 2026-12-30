import { threadRevision } from "./bot-thread.mjs"
import { validId } from "./records.mjs"

export function idleTarget(route) {
  if (route.startsWith("@idle:")) {
    const id = route.slice(6)
    if (id.startsWith("thread:")) {
      const parts = id.split(":")
      if (parts.length === 3 && validId(parts[1]) && validId(parts[2])) return id
    }
    if (validId(id) || (id.startsWith("bot:") && validId(id.slice(4)))) return id
  }
  return undefined
}

export async function transcriptRevision(get, id) {
  const page = await get("sessions/" + id + "/transcript?limit=1&before=0")
  if (
    !Array.isArray(page?.items) ||
    page.items.length ||
    page.hasMore !== false ||
    page.hasNewer !== false ||
    !Number.isSafeInteger(page.eventCursor) ||
    page.eventCursor < 0
  )
    throw new Error("Invalid chat revision")
  return page.eventCursor
}

function idleSource(routes, idleHome, id) {
  if (id?.startsWith("thread:")) {
    const [, bot, thread] = id.split(":")
    const home = idleHome?.(bot)
    if (home?.page?.id === thread && home.threads.has(thread)) return { owner: home.page }
  } else if (id?.startsWith("bot:")) {
    const owner = idleHome?.(id.slice(4))
    if (owner && !owner.page && validId(owner.expected.session))
      return { owner, session: owner.expected.session }
  } else {
    const owner = id && routes.get(id)
    if (owner && owner.id === id && !owner.path) return { owner, session: id }
  }
  throw new Error("Unknown chat")
}

export function watchIdleChat(routes, get, idleHome) {
  let active
  return (route) => {
    const id = idleTarget(route)
    const { owner, session } = idleSource(routes, idleHome, id)
    const pending = { route, ok: true, waiting: true }
    if (active) {
      if (!active.reply) return pending
      const completed = active
      active = undefined
      if (completed.owner === owner && completed.route === route) return completed.reply
    }
    const request = { route, owner }
    active = request
    const revision = session ? transcriptRevision(get, session) : threadRevision(get, owner)
    revision.then(
      (through) => {
        request.reply = { route, ok: true, through }
      },
      () => {
        request.reply = { route, ok: false }
      }
    )
    return pending
  }
}
