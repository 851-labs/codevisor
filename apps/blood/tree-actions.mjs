import { createEntries } from "./create-entry.mjs"

export function treeActions({ inspector, info, routes }, get, write, verifyTab) {
  const edits = write && createEntries({ inspector, info, routes, get, write, verifyTab })

  function reply(id, result) {
    const listing = inspector.reply(id, result)
    if (edits && id.startsWith("tree:")) edits.offer(id, listing)
    return listing
  }

  async function create(id) {
    const route = "@create-entry"
    const failure = { route, ok: false }
    if (!edits || Buffer.byteLength(id) > 8192 || !id.startsWith(route + ":")) return failure
    try {
      const input = JSON.parse(id.slice(route.length + 1))
      const result = await edits.create(input)
      return {
        route,
        ok: result.ok,
        create_ticket: result.ticket,
        create_status: result.status,
        entries: result.entry ? [result.entry] : []
      }
    } catch {
      return failure
    }
  }

  return { reply, create }
}
