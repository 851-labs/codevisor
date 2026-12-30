import { createEntries } from "./create-entry.mjs"
import { canImportFolders, canRecycle, recycle } from "./recycle.mjs"
import { importCommand } from "./tree-commands.mjs"
import { treeImports } from "./tree-imports.mjs"

export function treeActions(
  { inspector, info, routes, transfer },
  get,
  write,
  verifyTab,
  moveToTrash = canRecycle ? recycle : undefined
) {
  const canImport = Boolean(write && info.kind === "local" && transfer && canImportFolders)
  const imports = treeImports(canImport && transfer)
  const edits =
    write &&
    createEntries({
      inspector,
      info,
      routes,
      get,
      write,
      verifyTab,
      recycle: moveToTrash,
      upload: canImport ? imports.upload : undefined,
      stopped: imports.stopped
    })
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
    if (!busy && importCommand(route))
      return imports.read(route, id.slice(route.length + 1), edits?.importEntries)
    const trash = route === "@trash-entries"
    const operation = operations.get(route)
    const failure = { route, ok: false }
    if (!operation || busy || imports.busy() || !id.startsWith(route + ":")) return failure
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

  return { reply, edit, canTrash, canImport }
}
