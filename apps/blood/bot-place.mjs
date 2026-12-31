import { isDeepStrictEqual } from "node:util"

import { botEvents } from "./bot-events.mjs"
import { publicSource } from "./conversation-visibility.mjs"

const places = 8

function placedMarkers(context, events) {
  const rows = new Map()
  if (!events.length || !publicSource(context) || !Array.isArray(context.items)) return rows
  const allowed = new Set()
  for (const { origin, ...item } of context.items) {
    if (origin === "event" && publicSource(item, "user")) allowed.add(item.sequence)
  }
  for (const event of events) {
    if (event.thread && allowed.has(event.sequence)) rows.set(event.thread, event)
  }
  return rows
}

function precedes(context, marker) {
  if (!publicSource(context) || context.hasMore !== true || context.hasNewer !== false) return false
  const rows = context.items
  return (
    Number.isSafeInteger(marker.sequence + 1) &&
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.length <= 32 &&
    context.nextBefore === String(rows[0]?.sequence) &&
    context.nextAfter === "after:" + rows.at(-1)?.sequence &&
    Number.isSafeInteger(context.eventCursor) &&
    context.eventCursor >= 0 &&
    rows.every(
      (row, i) =>
        Number.isSafeInteger(row?.sequence) &&
        row.sequence > (i ? rows[i - 1].sequence : marker.sequence)
    )
  )
}

export function botPlaces(get) {
  const cache = new Map()
  function matching(owner) {
    const entry = cache.get(owner.id)
    if (!entry) return undefined
    if (owner.state === "active" && isDeepStrictEqual(owner, entry.owner)) return entry
    cache.delete(owner.id)
    return undefined
  }

  function store(owner, next) {
    cache.delete(owner.id)
    if (owner.state !== "active") return
    cache.set(owner.id, { owner, ...next })
    if (cache.size > places) cache.delete(cache.keys().next().value)
  }

  function save(home, page) {
    const owner = home.expected
    const marker = home.markers.get(page.id)
    if (!marker) return
    store(owner, { page, marker })
  }

  async function restore(home, context, events) {
    const owner = home.expected
    const remembered = matching(owner)
    home.markers = placedMarkers(context, events)
    if (!remembered) return undefined
    const { page, marker } = remembered
    const id = page.id
    if (!home.markers.has(id)) {
      if (!precedes(context, marker)) return undefined
      const path =
        "sessions/" + owner.session + "/transcript?limit=1&before=" + (marker.sequence + 1)
      const data = await get(path).catch(() => undefined)
      if (
        data?.items?.length !== 1 ||
        !Number.isSafeInteger(data.eventCursor) ||
        data.eventCursor < context.eventCursor ||
        !isDeepStrictEqual(placedMarkers(data, botEvents(owner, data)).get(id), marker)
      )
        return undefined
      home.markers.set(id, marker)
    }
    home.savedThread = page
    return id
  }

  function prune(routes) {
    for (const [id, value] of cache) {
      if (!isDeepStrictEqual(value.owner, routes.get(id))) cache.delete(id)
    }
  }

  return { save, restore, prune }
}
