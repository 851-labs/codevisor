import { validId } from "./records.mjs"

export function idleTarget(route) {
  if (route.startsWith("@idle:")) {
    const id = route.slice(6)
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

export function watchIdleChat(routes, get, idleHome) {
  let active
  return (route) => {
    const id = idleTarget(route)
    const bot = id?.startsWith("bot:")
    const owner = bot ? idleHome?.(id.slice(4)) : id && routes.get(id)
    const session = bot ? owner?.expected.session : id
    if (!owner || !validId(session) || (!bot && (owner.id !== id || owner.path)))
      throw new Error("Unknown chat")

    const pending = { route, ok: true, waiting: true }
    if (active) {
      if (!active.reply) return pending
      const completed = active
      active = undefined
      if (completed.owner === owner && completed.route === route) return completed.reply
    }
    const request = { route, owner }
    active = request
    transcriptRevision(get, session).then(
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
