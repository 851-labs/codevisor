import { randomUUID } from "node:crypto"
import { basename } from "node:path"

import { inspectProjectFolder } from "./project-folder.mjs"
import { projectRegistration } from "./project-registration.mjs"

const route = "@add-project"
const prefix = route + ":"
const limit = 12

export function projectPanel({ info, get, post, install, clones, inspect = inspectProjectFolder }) {
  const writable = typeof post === "function"
  const unresolved = new Map()
  let sheet
  let busy = false

  function offer(path) {
    if (typeof path !== "string" || !path.isWellFormed() || Buffer.byteLength(path) > 4096)
      throw new Error("Invalid folder")
    const selection = Object.freeze({ path, identity: Object.freeze(inspect(path)) })
    const key = randomUUID()
    return { selection, row: { key, name: basename(path), path } }
  }

  async function open() {
    sheet = { key: randomUUID(), choices: [] }
    if (!writable) return {}
    try {
      const [listing, recent] = await Promise.all([
        get("navigation"),
        get("projects/recommendations?limit=12")
      ])
      if (!Array.isArray(listing?.projects) || !Array.isArray(recent) || recent.length > limit)
        throw new Error("Invalid recent folders")
      const known = new Set(
        listing.projects.flatMap((p) =>
          (p?.locations ?? []).filter((l) => l?.serverId === info.id).map((l) => l.folderPath)
        )
      )
      for (const item of recent) {
        if (
          typeof item?.path !== "string" ||
          known.has(item.path) ||
          item.name !== basename(item.path)
        )
          continue
        known.add(item.path)
        try {
          sheet.choices.push(offer(item.path))
        } catch {
          continue
        }
      }
      return {}
    } catch {
      return { reason: "recent" }
    }
  }

  function choose(path) {
    const pick = offer(path)
    const others = sheet.choices.filter((entry) => entry.row.path !== path)
    sheet.choices = [pick, ...others.slice(0, limit - 1)]
    return { chosen: pick.row.key }
  }

  async function add(token) {
    const pick = sheet.choices.find((item) => item.row.key === token)
    if (!writable || !pick || (sheet.locked && sheet.locked !== token)) return { ok: false }
    const { path } = pick.selection
    if (!unresolved.has(path) && unresolved.size >= 32) return { ok: false }
    const attempt = unresolved.get(path) ?? projectRegistration({ info, get, post, inspect })
    let confirmed
    try {
      confirmed = await attempt.register(pick.selection)
      const page = install(confirmed)
      unresolved.delete(path)
      sheet.locked = token
      sheet.completed = true
      return { project_page: page }
    } catch (error) {
      if (error?.unlisted) {
        unresolved.delete(path)
        delete sheet.locked
        return { ok: false, reason: "unlisted" }
      }
      if (confirmed || error?.pending || unresolved.has(path)) {
        unresolved.set(path, attempt)
        sheet.locked = token
        return { ok: false, reason: "unconfirmed" }
      }
      return { ok: false }
    }
  }

  return async function change(raw) {
    const reject = { route, ok: false }
    if (busy || typeof raw !== "string" || !raw.startsWith(prefix) || raw.length > 32768)
      return reject
    busy = true
    try {
      const request = JSON.parse(raw.slice(prefix.length))
      const count = Object.keys(request).length
      const { op, key } = request
      let state
      if (op === "open" && count === 1) {
        state = { ...(await open()), ...clones?.resume() }
      } else if (!sheet || key !== sheet.key) {
        return reject
      } else if (op === "close" && count === 2) {
        sheet = undefined
        return { route, ok: true, key }
      } else if (sheet.completed) {
        return reject
      } else if (op === "choose" && count === 3 && !sheet.locked) {
        state = choose(request.path)
      } else if (op === "add" && count === 3) {
        state = await add(request.folder)
      } else if (writable && clones && !sheet.locked) {
        state = await clones.change(request)
        if (!state) return reject
        if (state.project_page) sheet.completed = true
      } else {
        return reject
      }
      const reply = { route, ok: true, key: sheet.key, ...state }
      if (op === "open" || op === "choose")
        reply.folders = sheet.choices.map((choice) => ({ ...choice.row }))
      return reply
    } catch {
      return reject
    } finally {
      busy = false
    }
  }
}
