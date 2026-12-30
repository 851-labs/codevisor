import { createEntries } from "./create-entry.mjs"
import { canRecycle, recycle } from "./recycle.mjs"

export function treeActions(
  { inspector, info, routes },
  get,
  write,
  verifyTab,
  moveToTrash = canRecycle ? recycle : undefined
) {
  const edits =
    write && createEntries({ inspector, info, routes, get, write, verifyTab, recycle: moveToTrash })
  const canTrash = Boolean(edits && info.kind === "local" && moveToTrash)
  const operations = new Map([
    ["@create-entry", edits?.create],
    ["@rename-entry", edits?.rename],
    ["@trash-entries", canTrash && edits.trash]
  ])
  let busy = false

  function reply(id, result) {
    const listing = inspector.reply(id, result)
    if (edits && id.startsWith("tree:")) edits.offer(id, listing)
    return listing
  }

  async function edit(id) {
    const route = id.slice(0, id.indexOf(":"))
    const trash = route === "@trash-entries"
    const operation = operations.get(route)
    const failure = { route, ok: false }
    if (!operation || busy || !id.startsWith(route + ":")) return failure
    if (Buffer.byteLength(id) > (trash ? 65536 : 8192)) return failure
    busy = true
    try {
      const input = JSON.parse(id.slice(route.length + 1))
      const result = await operation(input)
      if (trash)
        return {
          route,
          ok: result.ok,
          create_ticket: result.ticket,
          create_status: result.status,
          trashed_routes: result.removed
        }
      return {
        route,
        ok: result.ok,
        create_ticket: result.ticket,
        create_status: result.status,
        rename_routes: result.followed,
        create_key: result.ok ? edits.grant(result) : undefined,
        entries: result.entry ? [result.entry] : []
      }
    } catch {
      return failure
    } finally {
      busy = false
    }
  }

  return { reply, edit, canTrash }
}
