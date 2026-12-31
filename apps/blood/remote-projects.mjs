import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { clonePanel } from "./clone-panel.mjs"
import { connectedClone } from "./clone-project-check.mjs"
import { launchProjects, localFolder } from "./launch-project.mjs"
import { machineProjectGroups } from "./project-choices.mjs"
import { registeredFolderAt } from "./project-registration.mjs"
import {
  directoryListing,
  directoryName,
  directoryRequest,
  joinDirectory,
  suggestedDirectories,
  typedDirectory
} from "./remote-directories.mjs"

const route = "@directory"
const limit = 64

function ensure(condition) {
  if (!condition) throw new Error("Remote project unavailable")
}

export function connectedProjects(info, listing, sandbox) {
  return machineProjectGroups(info.id, listing, sandbox).flatMap(({ choice, members }) => {
    if (sandbox || members.length === 1) return [choice]
    return members.map(({ id, name, git, worktree }, i) => ({
      id,
      name: name + " (" + (i + 1) + "/" + members.length + ")",
      git,
      worktree,
      locations: 1
    }))
  })
}

function request(line) {
  ensure(
    typeof line === "string" && line.startsWith(route + ":") && Buffer.byteLength(line) < 16384
  )
  const body = JSON.parse(line.slice(route.length + 1))
  const { op, key } = body
  const fields = {
    browse: [],
    clone: ["key", "url", "name"],
    checkClone: ["key", "ticket"],
    stopClone: ["key", "ticket"],
    home: ["key"],
    up: ["key"],
    hidden: ["key"],
    next: ["key"],
    previous: ["key"],
    refresh: ["key"],
    suggestions: ["key"],
    back: ["key"],
    go: ["key", "value"],
    child: ["key", "index"],
    create: ["key", "value", "confirmed"],
    use: ["key", "confirmed"],
    close: ["key"]
  }
  ensure(typeof op === "string" && Object.hasOwn(fields, op))
  const keys = ["op", ...fields[op]]
  ensure(keys.length === Object.keys(body).length && keys.every((k) => Object.hasOwn(body, k)))
  if (op !== "browse") ensure(typeof key === "string" && key.length === 36)
  if (op === "create" || op === "use") ensure(body.confirmed === true)
  return body
}

function collision(a, b) {
  return a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase()
}

export async function verifyDirectory(transport, path, vacant = false) {
  const segments = path.split("/").slice(1)
  ensure(segments.length <= 64)
  let parent = "/"
  for (const name of segments) {
    const target = joinDirectory(parent, name)
    const entries = await transport.folderListing(
      "fs/entries?" + new URLSearchParams({ path: parent, showHidden: true })
    )
    ensure(entries?.path === parent && Array.isArray(entries.entries))
    const claims = entries.entries.filter(
      (e) => typeof e?.name === "string" && collision(e.name, name)
    )
    if (vacant && target === path) {
      ensure(claims.length === 0)
      return
    }
    ensure(claims.length === 1)
    const entry = claims[0]
    ensure(
      entry.isDirectory === true &&
        entry.isSymbolicLink === false &&
        entry.path === target &&
        entry.name === name
    )
    parent = target
  }
  ensure(!vacant && parent === path)
}

function projectAt(info, listing, path, at = 0) {
  const record = registeredFolderAt(info, listing, path, at)
  if (!record) return undefined
  const projects = connectedProjects(info, listing)
  const next = launchProjects(projects, info.id, listing)
  const folder = next.get(record.id)
  ensure(folder?.path === path)
  return { projects, next, folder, record }
}

function observe(info, path, baseline, project) {
  const folder = localFolder([project], info.id, project.id, false)
  ensure(path === folder.path)
  for (const earlier of baseline.projects) {
    ensure(!collision(earlier.id, folder.project))
    for (const location of earlier.locations) ensure(!collision(location.id, folder.location))
  }
  return folder
}

export function remoteProjects(info, transport, registry) {
  let current
  let home
  let busy = false
  const pending = new Map()
  const clones =
    transport.clone &&
    clonePanel({
      get: navigation,
      transport: transport.clone,
      confirm: async (evidence) => {
        const before = connectedClone({ ...evidence, info })
        await verifyDirectory(transport, before.path)
        const after = await navigation()
        ensure(after.eventCursor >= evidence.navigation.eventCursor)
        const latest = connectedClone({ ...evidence, navigation: after, info })
        ensure(isDeepStrictEqual(before, latest))
        const verified = projectAt(info, after, latest.path)
        ensure(verified?.record.id === latest.project)
        return install(after, verified)
      }
    })

  async function read(path, hidden) {
    const result = await transport.folderListing(directoryRequest(path, hidden))
    return directoryListing(result, path, hidden)
  }

  async function page(path, hidden, offset = 0) {
    const listing = await read(path, hidden)
    await transport.checkMachine()
    if (path === undefined) {
      ensure(!home || home === listing.path)
      home = listing.path
    }
    const entries = listing.entries
    const start = Math.min(offset, Math.max(0, Math.floor((entries.length - 1) / limit) * limit))
    const directory = {
      key: randomUUID(),
      path: listing.path,
      hidden,
      offset: start,
      total: entries.length,
      entries: entries.slice(start, start + limit)
    }
    current = { ...directory, parent: listing.parent }
    return { directory, ...clones?.resume() }
  }

  async function suggestions(folder) {
    const recent = await transport.folderListing("projects/recommendations?limit=12")
    const { projects } = await navigation()
    const entries = suggestedDirectories(info.id, projects, recent)
    await transport.checkMachine()
    const directory = {
      key: randomUUID(),
      path: folder.path,
      hidden: folder.hidden,
      suggestions: true,
      offset: 0,
      total: entries.length,
      entries
    }
    current = { ...directory, previous: folder.previous ?? folder.offset }
    return { directory, ...clones?.resume() }
  }

  async function navigation() {
    const listing = await transport.get("navigation")
    registry.checkProjects(listing)
    return listing
  }

  async function create(folder, name) {
    ensure(directoryName(name) && name.trim() === name)
    const path = joinDirectory(folder.path, name)
    const validate = async () => {
      if (folder.path !== "/") await verifyDirectory(transport, folder.path)
      const now = await read(folder.path, true)
      ensure(!now.entries.some((entry) => collision(entry.name, name)))
      await transport.checkMachine()
    }
    const receipt = await transport.write("POST", "fs/mkdir", { path }, validate, "remote-project")
    ensure(receipt?.path === path)
    await verifyDirectory(transport, path)
    return page(path, folder.hidden)
  }

  async function use({ path }) {
    ensure(path !== "/")
    const listing = await navigation()
    const found = projectAt(info, listing, path)
    let attempt = pending.get(path)
    if (!attempt) {
      attempt = { baseline: { eventCursor: listing.eventCursor }, existing: found?.folder }
      if (!found) {
        const validate = async () => {
          await verifyDirectory(transport, path)
          await read(path, false)
          const latest = await navigation()
          ensure(latest.eventCursor >= listing.eventCursor && !projectAt(info, latest, path))
          await transport.checkMachine()
          ensure(pending.size < 32)
          attempt.baseline = {
            eventCursor: latest.eventCursor,
            projects: latest.projects.map(({ id, locations }) => ({
              id,
              locations: locations.map((item) => ({ id: item.id }))
            }))
          }
          pending.set(path, attempt)
        }
        let receipt
        try {
          receipt = await transport.write(
            "POST",
            "projects",
            { folderPath: path },
            validate,
            "remote-project"
          )
        } catch {
          ensure(pending.has(path))
        }
        if (receipt !== undefined) {
          attempt.conflict = true
          attempt.receipt = observe(info, path, attempt.baseline, receipt)
          attempt.conflict = false
        }
      }
    }
    ensure(!attempt.conflict)
    await verifyDirectory(transport, path)
    const after = await navigation()
    const first = attempt.baseline.eventCursor + (attempt.existing ? 0 : 1)
    const result = projectAt(info, after, path, first)
    ensure(result)
    const { folder, record } = result
    if (attempt.existing) ensure(isDeepStrictEqual(attempt.existing, folder))
    else {
      const verified = observe(info, path, attempt.baseline, record)
      if (attempt.receipt) ensure(isDeepStrictEqual(verified, attempt.receipt))
    }
    const project_page = await install(after, result)
    pending.delete(path)
    return { project_page }
  }

  async function install(after, { projects, next, record }) {
    const project_page = { selected: record.id, projects }
    ensure(Buffer.byteLength(JSON.stringify(project_page)) < 900000)
    await transport.checkMachine()
    const preferences = registry.installProjects(after, projects, next)
    return { ...project_page, ...preferences }
  }

  async function dispatch(input) {
    const { op, key, value, index } = input
    if (op === "browse") {
      current = undefined
      return page(undefined, false)
    }
    ensure(current && current.key === key)
    const folder = current
    const { path, parent, hidden, entries, offset, total } = folder
    if (op === "close") {
      current = undefined
      return {}
    }
    if (op === "clone" || op === "checkClone" || op === "stopClone") {
      const result = await clones?.change(input)
      ensure(result)
      if (result.project_page) current = undefined
      return result
    }
    if (op === "home") return page(undefined, hidden)
    if (op === "suggestions") return suggestions(folder)
    if (folder.suggestions) {
      if (op === "back") return page(path, hidden, folder.previous)
      if (op === "refresh") return suggestions(folder)
      ensure(op === "child" && Number.isInteger(index) && index >= 0 && index < entries.length)
      const target = entries[index].location
      await verifyDirectory(transport, target)
      return page(target, hidden)
    }
    if (op === "hidden") return page(path, !hidden)
    if (op === "refresh") return page(path, hidden, offset)
    if (op === "go") return page(typedDirectory(value, home), hidden)
    if (op === "up" && parent) return page(parent, hidden)
    if (op === "next" && offset + limit < total) return page(path, hidden, offset + limit)
    if (op === "previous" && offset >= limit) return page(path, hidden, offset - limit)
    if (op === "child") {
      ensure(Number.isInteger(index) && index >= 0 && index < entries.length)
      return page(joinDirectory(path, entries[index].name), hidden)
    }
    ensure(op === "use" || op === "create")
    current = undefined
    return op === "use" ? use(folder) : create(folder, value)
  }

  return async (line) => {
    const failure = { route, ok: false }
    if (busy || transport.sandbox) return failure
    busy = true
    try {
      const input = request(line)
      await transport.checkMachine()
      const result = await dispatch(input)
      return { route, ok: true, ...(input.key && { key: input.key }), ...result }
    } catch {
      return failure
    } finally {
      busy = false
    }
  }
}
