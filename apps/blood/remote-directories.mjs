import { posix } from "node:path"

function ensure(value) {
  if (!value) throw new Error("Remote folder unavailable")
}

export function directoryName(value) {
  return (
    typeof value === "string" &&
    value !== "" &&
    value !== "." &&
    value !== ".." &&
    value.isWellFormed() &&
    !/[/\\\p{Cc}\p{Bidi_Control}]/u.test(value) &&
    Buffer.byteLength(value) <= 1024
  )
}

export function directoryPath(value) {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    Buffer.byteLength(value) <= 4096 &&
    (value === "/" || value.slice(1).split("/").every(directoryName))
  )
}

export function joinDirectory(parent, name) {
  ensure(directoryPath(parent) && directoryName(name))
  const path = posix.join(parent, name)
  ensure(directoryPath(path))
  return path
}

export function directoryRequest(path, hidden) {
  ensure(path === undefined || directoryPath(path))
  ensure(typeof hidden === "boolean")
  const query = new URLSearchParams()
  if (path !== undefined) query.set("path", path)
  if (hidden) query.set("showHidden", "true")
  return "fs/list" + (query.size ? "?" + query.toString() : "")
}

export function directoryRead(route) {
  if (route === "projects/recommendations?limit=12") return true
  if (route === "fs/entries?path=%2F&showHidden=true") return true
  if (typeof route !== "string" || !route.startsWith("fs/list")) return false
  const params = new URLSearchParams(route.slice("fs/list".length))
  try {
    return directoryRequest(params.get("path") ?? undefined, params.has("showHidden")) === route
  } catch {
    return false
  }
}

export function directoryWrite(method, route, body) {
  if (method !== "POST" || !body || Array.isArray(body) || Object.keys(body).length !== 1)
    return false
  if (route !== "projects" && route !== "fs/mkdir") return false
  const path = route === "projects" ? body.folderPath : body.path
  return directoryPath(path) && path !== "/"
}

export function directoryListing(value, path, hidden) {
  ensure(directoryPath(value?.path) && (path === undefined || value.path === path))
  const parent = posix.dirname(value.path)
  ensure(value.parent === (value.path === "/" ? null : parent))
  ensure(Array.isArray(value.entries))
  const seen = new Set()
  const entries = []
  for (const row of value.entries) {
    if (!directoryName(row?.name)) continue
    ensure(row.path === joinDirectory(value.path, row.name))
    ensure(!seen.has(row.name) && typeof row.isGitRepo === "boolean")
    seen.add(row.name)
    if (hidden || !row.name.startsWith(".")) entries.push({ name: row.name, git: row.isGitRepo })
  }
  return { path: value.path, parent: value.parent, hidden, entries }
}

export function suggestedDirectories(server, projects, recent) {
  ensure(Array.isArray(recent) && recent.length <= 12)
  const seen = new Set(
    projects.flatMap((p) =>
      (p.locations ?? []).filter((l) => l.serverId === server).map((l) => l.folderPath)
    )
  )
  const entries = []
  for (const item of recent) {
    const location = item?.path
    if (!directoryPath(location) || location === "/" || seen.has(location)) continue
    const name = posix.basename(location)
    if (item.name !== name) continue
    seen.add(location)
    entries.push({ name, location, git: false })
  }
  return entries
}

export function typedDirectory(value, home) {
  ensure(typeof value === "string")
  const requested = value.trim().replace(/\/+$/, "") || (value.trim().startsWith("/") ? "/" : "")
  if (requested === "~") return home
  const path = requested.startsWith("~/")
    ? (home === "/" ? "" : home) + requested.slice(1)
    : requested
  ensure(directoryPath(path))
  return path
}
